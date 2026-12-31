import { createHash } from "node:crypto"
import { realpath, stat, unlink } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"
import {
  loadAccountsDir,
  parseAccountFile,
  refreshAccount,
  serializeAccount,
  writeJSONAtomic,
  type AccountRecord,
} from "./accounts"
import { fetchWhamUsage } from "./codex"
import type { Store } from "./store"
import type { ProviderSettings, ProviderUpdate, AccountHealthCheck } from "./managementTypes"
export type { ProviderSettings, ProviderUpdate, AccountHealthCheck } from "./managementTypes"

type Storage = { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
type ManagementState = {
  removed: string[]
  providers: Record<string, Omit<ProviderSettings, "accountID">>
  slugs: Record<string, string>
}
const KEY = "accountManagement.v1"
const unsafeID = (id: string) => typeof id !== "string" || !id || ["__proto__", "prototype", "constructor"].includes(id)
const defaults = (accountID: string): ProviderSettings => ({ accountID, name: "", enabled: true, models: [] })
const pathKey = (path: string) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path))

/**
 * A copy whose sign-in was rejected takes the source file's tokens once the user signs in again there.
 * A working copy never does: sharing one refresh token means whichever client refreshes first logs the other out.
 */
function shouldAdoptSource(live: AccountRecord | undefined, copy: AccountRecord, source: AccountRecord) {
  return (
    live?.disabledByAuth === true &&
    !!source.refreshToken &&
    source.refreshToken !== copy.refreshToken &&
    source.source === copy.source
  )
}

function takeCredentials(target: AccountRecord, from: AccountRecord) {
  target.accessToken = from.accessToken
  target.refreshToken = from.refreshToken
  target.idToken = from.idToken
  target.expiresAt = from.expiresAt
  target.clientID = from.clientID
  target.accountID = from.accountID
  target.email = from.email
  target.planType = from.planType
  target.source = from.source
  target.extra = from.extra
}

/** Account lifecycle and provider preferences shared by both native clients. */
export function createAccountManager(options: { storage: Storage; sourceDir: string; copyDir: string }) {
  if (pathKey(options.sourceDir) === pathKey(options.copyDir))
    throw new Error("Source accounts and plugin account storage must be different directories")
  let writes: Promise<unknown> = Promise.resolve()
  let current: AccountRecord[] = []

  async function state(): Promise<ManagementState> {
    const raw = await options.storage.get(KEY)
    if (!raw || typeof raw !== "object") return { removed: [], providers: {}, slugs: {} }
    const value = raw as Partial<ManagementState>
    const providers: ManagementState["providers"] = {}
    for (const [id, settings] of Object.entries(value.providers ?? {})) {
      if (unsafeID(id)) continue
      try {
        const valid = validateProvider({ accountID: id, ...settings })
        const { accountID: _, ...saved } = valid
        providers[id] = saved
      } catch {
        // A malformed persisted override must not prevent loading other accounts.
      }
    }
    return {
      removed: Array.isArray(value.removed) ? value.removed.filter((id) => typeof id === "string") : [],
      providers,
      slugs: Object.fromEntries(
        Object.entries(value.slugs ?? {}).filter(
          ([id, slug]) => !unsafeID(id) && typeof slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug),
        ),
      ),
    }
  }

  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const pending = writes.then(operation)
    writes = pending.then(
      () => undefined,
      () => undefined,
    )
    return pending
  }

  async function readAccounts(saved: ManagementState): Promise<AccountRecord[]> {
    await assertSeparateDirs()
    // Source files seed plugin-owned copies once; imported copies survive source removal.
    const copies = await loadAccountsDir(options.copyDir)
    const previous = new Map(current.map((account) => [account.id, account]))
    const adopted = new Set<string>()
    const byID = new Map<string, AccountRecord>()
    for (const account of copies) {
      if (!unsafeID(account.id) && !saved.removed.includes(account.id) && (account.accessToken || account.refreshToken))
        byID.set(account.id, account)
    }
    /* oxlint-disable no-await-in-loop -- Serialize account lifecycle writes to preserve removal and refresh ordering. */
    for (const account of await loadAccountsDir(options.sourceDir)) {
      if (unsafeID(account.id) || saved.removed.includes(account.id) || (!account.accessToken && !account.refreshToken))
        continue
      const copy = byID.get(account.id)
      if (copy) {
        if (!shouldAdoptSource(previous.get(account.id), copy, account)) continue
        takeCredentials(copy, account)
        await writeJSONAtomic(copy.filePath, serializeAccount(copy))
        adopted.add(account.id)
        continue
      }
      const dest = join(
        options.copyDir,
        `source-${createHash("sha256").update(account.id).digest("hex").slice(0, 24)}.json`,
      )
      await writeJSONAtomic(dest, serializeAccount(account))
      account.filePath = dest
      byID.set(account.id, account)
    }
    /* oxlint-enable no-await-in-loop */
    const usedSlugs = new Set(Object.values(saved.slugs))
    let slugsChanged = false
    current = [...byID.values()].map((account) => {
      const old = previous.get(account.id)
      let slug = saved.slugs[account.id]
      if (!slug) {
        slug = account.slug
        let suffix = 2
        while (usedSlugs.has(slug)) slug = `${account.slug}-${suffix++}`
        saved.slugs[account.id] = slug
        slugsChanged = true
      }
      account.slug = slug
      usedSlugs.add(slug)
      // Keep the same live record and single-flight refresh promise across reloads.
      if (old && resolve(old.filePath) === resolve(account.filePath)) {
        if (adopted.has(account.id)) {
          takeCredentials(old, account)
          old.disabled = undefined
          old.disabledByAuth = undefined
          return old
        }
        // A second host may have rotated this shared copy since our last load.
        // Do not replace the live record or overwrite its in-flight refresh.
        if (!old.inflight && account.expiresAt > old.expiresAt) takeCredentials(old, account)
        return old
      }
      return account
    })
    if (slugsChanged) await options.storage.set(KEY, saved)
    return current
  }

  async function getProvider(accountID: string): Promise<ProviderSettings> {
    const saved = await state()
    return {
      ...defaults(accountID),
      ...saved.providers[accountID],
      accountID,
      ...(saved.removed.includes(accountID) ? { enabled: false } : {}),
    }
  }

  async function assertSeparateDirs() {
    const source = await realpath(options.sourceDir).catch(() => resolve(options.sourceDir))
    const copies = await realpath(options.copyDir).catch(() => resolve(options.copyDir))
    if (pathKey(source) === pathKey(copies))
      throw new Error("Source accounts and plugin account storage must be different directories")
  }

  return {
    load: () => serial(async () => readAccounts(await state())),
    getProvider,
    getProviders: async () => {
      await writes
      const saved = await state()
      return {
        providers: current.map((account) => ({
          ...defaults(account.id),
          ...saved.providers[account.id],
          accountID: account.id,
        })),
      }
    },
    updateProvider: (input: ProviderUpdate) =>
      serial(async () => {
        if (!current.some((account) => account.id === input.accountID)) throw new Error("Account not found")
        const saved = await state()
        const next = validateProvider({ ...defaults(input.accountID), ...saved.providers[input.accountID], ...input })
        const { accountID, ...settings } = next
        saved.providers[accountID] = settings
        await options.storage.set(KEY, saved)
        return next
      }),
    importAccount: (input: { filePath: string }) =>
      serial(async () => {
        if (typeof input.filePath !== "string" || !isAbsolute(input.filePath))
          throw new Error("Choose an absolute auth JSON file path")
        let account: AccountRecord
        try {
          const metadata = await stat(input.filePath)
          if (!metadata.isFile() || metadata.size > 1_048_576) throw new Error("Invalid auth file")
          const raw: unknown = JSON.parse(await Bun.file(input.filePath).text())
          validateAuthFile(raw)
          account = parseAccountFile(input.filePath, raw)
        } catch {
          throw new Error(
            "Unable to import: choose a readable CPA, Codex CLI, or token-sharing auth JSON file (maximum 1 MB)",
          )
        }
        const saved = await state()
        if (current.some((existing) => existing.id === account.id))
          throw new Error("This account is already connected; refresh it or remove it before importing again")
        const name = `import-${createHash("sha256").update(account.id).digest("hex").slice(0, 24)}.json`
        const dest = join(options.copyDir, name)
        await writeJSONAtomic(dest, serializeAccount(account))
        saved.removed = saved.removed.filter((id) => id !== account.id)
        await options.storage.set(KEY, saved)
        return readAccounts(saved)
      }),
    saveSignedInAccount: (raw: unknown) =>
      serial(async () => {
        let account: AccountRecord
        try {
          validateAuthFile(raw)
          account = parseAccountFile("", raw)
          if (account.source === "siwc") {
            if (!account.clientID || account.clientID === "dynamic_agent_client") throw new Error("Invalid sign-in")
          } else if (!account.refreshToken || !account.accountID) throw new Error("Invalid sign-in")
          if (!account.refreshToken) throw new Error("Invalid sign-in")
        } catch {
          throw new Error("ChatGPT sign-in could not be saved.")
        }
        const saved = await state()
        const existing = current.find((row) => row.id === account.id)
        const dest =
          existing?.filePath ??
          join(
            options.copyDir,
            `${account.source === "siwc" ? "siwc" : "codex"}-${createHash("sha256").update(account.id).digest("hex").slice(0, 24)}.json`,
          )
        account.filePath = dest
        await writeJSONAtomic(dest, serializeAccount(account))
        if (existing) {
          existing.accessToken = account.accessToken
          existing.refreshToken = account.refreshToken
          existing.idToken = account.idToken
          existing.expiresAt = account.expiresAt
          existing.clientID = account.clientID
          existing.email = account.email
          existing.planType = account.planType
          existing.source = account.source
          existing.extra = account.extra
          existing.accountID = account.accountID
          existing.filePath = dest
          if (existing.disabledByAuth) {
            existing.disabled = undefined
            existing.disabledByAuth = undefined
          }
        }
        const created = !existing
        saved.removed = saved.removed.filter((id) => id !== account.id)
        await options.storage.set(KEY, saved)
        return { accounts: await readAccounts(saved), created }
      }),
    removeAccount: (input: { accountID: string }) =>
      serial(async () => {
        await assertSeparateDirs()
        const removing = current.find((account) => account.id === input.accountID)
        if (!removing) throw new Error("Account not found")
        const saved = await state()
        saved.removed = [...new Set([...saved.removed, input.accountID])]
        // Persist first so a source watcher cannot resurrect the account after a crash.
        await options.storage.set(KEY, saved)
        removing.removed = true
        removing.disabled = "Account removed"
        await removing.inflight?.catch(() => undefined)
        /* oxlint-disable no-await-in-loop -- Serialize account lifecycle writes to preserve removal and refresh ordering. */
        for (const account of await loadAccountsDir(options.copyDir)) {
          if (account.id !== input.accountID) continue
          const path = resolve(account.filePath)
          const inside = relative(resolve(options.copyDir), path)
          if (!inside || inside.startsWith("..") || isAbsolute(inside))
            throw new Error("Refusing to remove an account outside plugin storage")
          await unlink(path).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error
          })
        }
        /* oxlint-enable no-await-in-loop */
        return readAccounts(saved)
      }),
  }
}

function validateProvider(input: ProviderSettings): ProviderSettings {
  if (unsafeID(input.accountID)) throw new Error("Invalid account ID")
  if (typeof input.name !== "string" || input.name.trim().length > 80)
    throw new Error("Provider names must be at most 80 characters")
  if (typeof input.enabled !== "boolean") throw new Error("Provider enabled must be a boolean")
  if (
    !Array.isArray(input.models) ||
    input.models.length > 200 ||
    input.models.some((model) => typeof model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(model))
  )
    throw new Error("Invalid provider model list")
  return {
    accountID: input.accountID,
    name: input.name.trim(),
    enabled: input.enabled,
    models: [...new Set(input.models)],
  }
}

function validateAuthFile(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid auth object")
  const outer = raw as Record<string, unknown>
  const token = outer.tokens ?? outer
  if (!token || typeof token !== "object" || Array.isArray(token)) throw new Error("Invalid token object")
  const fields = token as Record<string, unknown>
  for (const name of [
    "access_token",
    "refresh_token",
    "id_token",
    "account_id",
    "email",
    "plan_type",
    "client_id",
    "expired",
    "expires_at",
  ]) {
    if (fields[name] !== undefined && typeof fields[name] !== "string") throw new Error("Invalid credential field")
  }
  if (!fields.access_token && !fields.refresh_token) throw new Error("Missing credentials")
  const account = parseAccountFile("", raw)
  if (!account.accountID && account.email === "unknown") throw new Error("Missing account identity")
  if (unsafeID(account.id)) throw new Error("Invalid account identity")
}

export type AccountCheckResult = AccountHealthCheck

/** Validate credentials against a live quota request without exposing token strings. */
export async function checkAccountHealth(
  account: AccountRecord,
  store: Pick<Store, "saveQuota">,
  input: { forceRefresh?: boolean } = {},
): Promise<AccountCheckResult> {
  const result: AccountCheckResult = {
    accountID: account.id,
    checkedAt: Date.now(),
    expiresAt: account.expiresAt,
    credentials: "error",
    quota: "error",
  }
  try {
    const token = await refreshAccount(account, input.forceRefresh ?? false)
    result.expiresAt = account.expiresAt
    if (account.source === "siwc") {
      if (account.disabledByAuth && !account.removed) {
        account.disabled = undefined
        account.disabledByAuth = undefined
      }
      return {
        ...result,
        credentials: "valid",
        quota: "unavailable",
        message:
          "Credentials checked. Recorded token totals still update from requests. ChatGPT plan windows are not on this sign-in.",
      }
    }
    const usage = await fetchWhamUsage(account, token)
    if (!usage)
      return {
        ...result,
        message: "The upstream quota check was rejected. Refresh sign-in credentials or try again later.",
      }
    result.credentials = "valid"
    if (account.disabledByAuth && !account.removed) {
      account.disabled = undefined
      account.disabledByAuth = undefined
    }
    await store.saveQuota(account.id, undefined, usage.snapshot)
    return { ...result, credentials: "valid", quota: "updated", snapshot: usage.snapshot }
  } catch {
    return {
      ...result,
      message: "Unable to check this account. Check your connection and sign-in credentials, then try again.",
    }
  }
}
