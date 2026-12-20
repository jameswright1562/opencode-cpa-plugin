import { createHash } from "node:crypto"
import { mkdir, readdir, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

/** Legacy Codex OAuth client (CPA internal/auth/codex ClientID). */
export const LEGACY_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"
export const LEGACY_TOKEN_URL = "https://auth.openai.com/oauth/token"
export const SIWC_TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token"

export type AccountRecord = {
  id: string
  slug: string
  email: string
  planType: string
  accountID: string
  clientID: string
  accessToken: string
  refreshToken: string
  idToken?: string
  expiresAt: number
  filePath: string
  source: "cpa" | "siwc" | "codex-cli"
  /** Unknown fields from the source file, preserved verbatim on write-back. */
  extra?: Record<string, unknown>
  models: string[]
  disabled?: string
  /** Runtime authentication failure, distinct from an intentional source-file disable. */
  disabledByAuth?: boolean
  /** Local lifecycle guard: removed accounts must never persist rotated credentials. */
  removed?: boolean
  inflight?: Promise<string>
}

type TokenShape = {
  access_token?: string
  refresh_token?: string
  id_token?: string
  account_id?: string
  email?: string
  plan_type?: string
  expired?: string
  expires_at?: string
  client_id?: string
}

export function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/@.*$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return slug || "account"
}

/** Decode (never verify) an id_token JWT; routing metadata only. */
export function claimsFromIdToken(idToken: string | undefined) {
  if (!idToken) return {}
  const payload = idToken.split(".")[1]
  if (!payload) return {}
  try {
    const json = Buffer.from(payload, "base64url").toString("utf8")
    const claims = JSON.parse(json) as Record<string, unknown>
    const auth = (claims["https://api.openai.com/auth"] ?? {}) as Record<string, unknown>
    return {
      accountID: pickString(auth["chatgpt_account_id"]),
      planType: pickString(auth["chatgpt_plan_type"]),
      email: pickString(claims["email"]),
    }
  } catch {
    return {}
  }
}

function pickString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

function expiryOf(shape: TokenShape): number {
  const raw = shape.expired ?? shape.expires_at
  const parsed = raw ? Date.parse(raw) : NaN
  return Number.isNaN(parsed) ? 0 : parsed
}

const KNOWN_FIELDS = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "account_id",
  "email",
  "plan_type",
  "expired",
  "expires_at",
  "client_id",
  "tokens",
  "last_refresh",
])

/** Normalize CPA legacy, SIWC token-sharing, and Codex CLI auth file shapes. */
export function parseAccountFile(filePath: string, raw: unknown): AccountRecord {
  const obj = (raw ?? {}) as Record<string, unknown>
  const nested = (obj["tokens"] ?? obj) as TokenShape
  const shape: TokenShape = { ...nested }
  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj["tokens"] ? (obj["tokens"] as object) : obj)) {
    if (!KNOWN_FIELDS.has(key)) extra[key] = value
  }
  for (const [key, value] of Object.entries(obj)) {
    if (key !== "tokens" && !KNOWN_FIELDS.has(key)) extra[key] = value
  }
  const claims = claimsFromIdToken(shape.id_token)
  const email = shape.email ?? claims.email ?? "unknown"
  const accountID = shape.account_id ?? claims.accountID ?? ""
  const source: AccountRecord["source"] = shape.client_id ? "siwc" : obj["tokens"] ? "codex-cli" : "cpa"
  return {
    id: accountID || createHash("sha256").update(email).digest("hex").slice(0, 16),
    slug: slugify(email),
    email,
    planType: shape.plan_type ?? claims.planType ?? "unknown",
    accountID,
    clientID: shape.client_id ?? LEGACY_CLIENT_ID,
    accessToken: shape.access_token ?? "",
    refreshToken: shape.refresh_token ?? "",
    idToken: shape.id_token,
    expiresAt: expiryOf(shape),
    filePath,
    source,
    extra,
    models: [],
    disabled:
      obj["disabled"] === true
        ? "Disabled in account file"
        : typeof obj["disabled"] === "string"
          ? obj["disabled"]
          : undefined,
  }
}

/**
 * Load accounts from `dir`, working on plugin-owned copies when `copyDir`
 * is given: source files (e.g. a live CPA auths directory) are never written
 * by the plugin — refresh rotation writes only to the copies.
 */
export async function loadAccountsDir(dir: string, copyDir?: string): Promise<AccountRecord[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  if (copyDir) await mkdir(copyDir, { recursive: true, mode: 0o700 }).catch(() => undefined)
  const accounts: AccountRecord[] = []
  const usedSlugs = new Set<string>()
  /* oxlint-disable no-await-in-loop -- Read seeded accounts in order before assigning stable slugs. */
  for (const name of names.filter((n) => n.endsWith(".json")).toSorted()) {
    try {
      const srcPath = join(dir, name)
      let loadPath = srcPath
      if (copyDir) {
        const dest = join(copyDir, name)
        if (!(await Bun.file(dest).exists())) {
          const seed = parseAccountFile(srcPath, JSON.parse(await Bun.file(srcPath).text()))
          await writeJSONAtomic(dest, serializeAccount(seed))
        }
        loadPath = dest
      }
      const raw = JSON.parse(await Bun.file(loadPath).text())
      const account = parseAccountFile(loadPath, raw)
      let slug = account.slug
      let n = 2
      while (usedSlugs.has(slug)) slug = `${account.slug}-${n++}`
      account.slug = slug
      usedSlugs.add(slug)
      accounts.push(account)
    } catch {
      // Skip unreadable/non-account JSON files in the directory.
    }
  }
  /* oxlint-enable no-await-in-loop */
  return accounts
}

export function serializeAccount(a: AccountRecord): Record<string, unknown> {
  const core = {
    access_token: a.accessToken,
    refresh_token: a.refreshToken,
    id_token: a.idToken,
    account_id: a.accountID,
    email: a.email,
    plan_type: a.planType,
    expired: new Date(a.expiresAt).toISOString(),
    last_refresh: new Date().toISOString(),
  }
  // Preserve CPA/codex extras (type, prefix, disabled, ...) verbatim; refreshed
  // core fields always win. A plugin-side disable wins over a preserved false.
  if (a.source === "codex-cli") {
    const { tokens: extraTokens, ...outer } = a.extra ?? {}
    return { ...outer, tokens: { ...(extraTokens as object | undefined), ...core } }
  }
  const merged: Record<string, unknown> = {
    ...a.extra,
    ...core,
    ...(a.source === "siwc" ? { client_id: a.clientID } : {}),
  }
  if (a.disabled !== undefined && !a.disabledByAuth) merged["disabled"] = a.disabled
  return merged
}

export async function writeJSONAtomic(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  try {
    await rename(tmp, path)
  } catch (err) {
    await Bun.file(tmp)
      .delete()
      .catch(() => undefined)
    throw err
  }
}

type TokenResponse = { access_token: string; refresh_token?: string; id_token?: string; expires_in?: number }

export class RefreshRejected extends Error {}

/** Single-flight refresh; persists rotated tokens before returning the new access token. */
export function refreshAccount(a: AccountRecord, force = false): Promise<string> {
  if (a.removed) return Promise.reject(new Error("Account removed"))
  if (a.inflight) return a.inflight
  if (!force && a.expiresAt - Date.now() > 60_000 && a.accessToken) return Promise.resolve(a.accessToken)
  a.inflight = (async () => {
    const siwc = a.source === "siwc"
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: a.clientID,
      refresh_token: a.refreshToken,
      ...(siwc ? { resource: "https://api.openai.com/v1" } : { scope: "openid profile email" }),
    })
    const res = await fetch(siwc ? SIWC_TOKEN_URL : LEGACY_TOKEN_URL, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body,
    })
    if (!res.ok) {
      const message = `token refresh failed (${res.status})`
      const reason = res.status === 400 ? await res.json().catch(() => undefined) : undefined
      if (res.status === 401 || res.status === 403 || reason?.error === "invalid_grant") {
        throw new RefreshRejected(message)
      }
      throw new Error(message)
    }
    const tokens = (await res.json()) as TokenResponse
    if (!tokens?.access_token || typeof tokens.access_token !== "string")
      throw new Error("Missing refreshed access token")
    a.accessToken = tokens.access_token
    if (tokens.refresh_token) a.refreshToken = tokens.refresh_token
    if (tokens.id_token) a.idToken = tokens.id_token
    a.expiresAt = Date.now() + (tokens.expires_in ?? 3600) * 1000
    const claims = claimsFromIdToken(a.idToken)
    if (claims.accountID) a.accountID = claims.accountID
    if (claims.planType) a.planType = claims.planType
    if (claims.email) a.email = claims.email
    if (!a.removed) await writeJSONAtomic(a.filePath, serializeAccount(a))
    return a.accessToken
  })().finally(() => {
    a.inflight = undefined
  })
  return a.inflight
}
