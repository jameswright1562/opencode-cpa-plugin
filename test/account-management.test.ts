import assert from "node:assert/strict"
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAccountManager, checkAccountHealth } from "../src/accountManagement"
import { parseResetCredits } from "../src/codex"
import { loadAccountsDir, parseAccountFile, refreshAccount, serializeAccount } from "../src/accounts"
import type { QuotaSnapshot } from "../src/store"

const roots: string[] = []
const originalFetch = globalThis.fetch
afterEach(async () => {
  globalThis.fetch = originalFetch
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "cpa-management-"))
  roots.push(root)
  const sourceDir = join(root, "source")
  const copyDir = join(root, "copies")
  await mkdir(sourceDir)
  const data = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => structuredClone(data.get(key)),
    set: async (key: string, value: unknown) => {
      data.set(key, structuredClone(value))
    },
  }
  const options = { sourceDir, copyDir, storage }
  return { root, ...options, manager: createAccountManager(options) }
}
const auth = (id = "one", email = "same@example.test") => ({
  account_id: id,
  email,
  access_token: "private-access",
  refresh_token: "private-refresh",
  expires_at: "2099-01-01T00:00:00Z",
})

test("removal deletes only local credentials and survives source reload and restart", async () => {
  const fixture = await createFixtureWithSource()
  const [account] = await fixture.manager.load()
  assert(account)
  expect(account.filePath.startsWith(fixture.copyDir)).toBe(true)
  expect(await fixture.manager.removeAccount({ accountID: account.id })).toEqual([])
  expect(await readdir(fixture.copyDir)).toEqual([])
  expect(JSON.parse(await Bun.file(fixture.path).text())).toEqual(auth())
  expect(await fixture.manager.load()).toEqual([])
  expect(await createAccountManager(fixture).load()).toEqual([])
  expect((await fixture.manager.getProvider(account.id)).enabled).toBe(false)
  const imported = await fixture.manager.importAccount({ filePath: fixture.path })
  expect(imported.map((entry) => entry.id)).toEqual(["one"])
  expect((await fixture.manager.getProvider(account.id)).enabled).toBe(true)
})

async function createFixtureWithSource() {
  const value = await createFixture()
  const path = join(value.sourceDir, "account.json")
  await writeFile(path, JSON.stringify(auth()))
  return { ...value, path }
}

test("imports work without a source directory and reject malformed or duplicate auth files without leaking tokens", async () => {
  const value = await createFixture()
  await rm(value.sourceDir, { recursive: true })
  const path = join(value.root, "auth.json")
  await writeFile(path, JSON.stringify({ tokens: auth() }))
  await value.manager.load()
  expect((await value.manager.importAccount({ filePath: path }))[0]?.source).toBe("codex-cli")
  expect((await createAccountManager(value).load())[0]?.id).toBe("one")
  await expect(value.manager.importAccount({ filePath: path })).rejects.toThrow("already connected")
  await expect(value.manager.importAccount({ filePath: "relative.json" })).rejects.toThrow("absolute")
  await writeFile(path, JSON.stringify({ access_token: "very-secret", email: 123 }))
  await expect(value.manager.importAccount({ filePath: path })).rejects.toThrow("Unable to import")
  await writeFile(path, JSON.stringify({ random: "private-access" }))
  await expect(value.manager.importAccount({ filePath: path })).rejects.toThrow("Unable to import")
})

test("provider updates persist, preserve live account objects and reject invalid settings", async () => {
  const value = await createFixtureWithSource()
  const [account] = await value.manager.load()
  assert(account)
  await Promise.all([
    value.manager.updateProvider({ accountID: "one", name: " Work " }),
    value.manager.updateProvider({ accountID: "one", enabled: false, models: ["gpt-6.1-sol", "gpt-6.1-sol"] }),
  ])
  expect(await value.manager.getProviders()).toEqual({
    providers: [{ accountID: "one", name: "Work", enabled: false, models: ["gpt-6.1-sol"] }],
  })
  expect((await value.manager.load())[0]).toBe(account)
  expect(account.removed).toBeUndefined()
  expect(account.disabled).toBeUndefined()
  expect(await createAccountManager(value).getProvider("one")).toEqual({
    accountID: "one",
    name: "Work",
    enabled: false,
    models: ["gpt-6.1-sol"],
  })
  await expect(value.manager.updateProvider({ accountID: "one", models: ["bad\nmodel"] })).rejects.toThrow()
  await expect(value.manager.updateProvider({ accountID: "one", name: "a".repeat(81) })).rejects.toThrow()
  await expect(value.manager.updateProvider({ accountID: "missing", enabled: true })).rejects.toThrow("not found")
})

test("provider slugs stay stable after colliding accounts are removed and the plugin restarts", async () => {
  const value = await createFixture()
  await writeFile(join(value.sourceDir, "a.json"), JSON.stringify(auth("one", "same@example.test")))
  await writeFile(join(value.sourceDir, "b.json"), JSON.stringify(auth("two", "same@another.test")))
  const accounts = await value.manager.load()
  expect(new Set(accounts.map((entry) => entry.slug)).size).toBe(2)
  const second = accounts.find((entry) => entry.id === "two")!
  await value.manager.removeAccount({ accountID: "one" })
  expect((await createAccountManager(value).load())[0]?.slug).toBe(second.slug)
})

test("source and copy directory equality cannot allow source deletion", async () => {
  const value = await createFixture()
  expect(() => createAccountManager({ ...value, copyDir: value.sourceDir })).toThrow("different directories")
  if (process.platform === "win32")
    expect(() => createAccountManager({ ...value, copyDir: value.sourceDir.toUpperCase() })).toThrow()
})

test("removal during a token refresh cannot recreate the deleted credential copy", async () => {
  const value = await createFixtureWithSource()
  const [account] = await value.manager.load()
  assert(account)
  let respond!: (response: Response) => void
  globalThis.fetch = Object.assign(
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve
      }),
    { preconnect: originalFetch.preconnect },
  )
  const refresh = refreshAccount(account, true)
  const removal = value.manager.removeAccount({ accountID: account.id })
  // Storage commits on a microtask before awaiting the active token refresh.
  for (let attempt = 0; attempt < 20 && !account.removed; attempt++)
    // eslint-disable-next-line no-await-in-loop -- Observe the serialized lifecycle transition before resolving refresh.
    await new Promise((resolve) => setTimeout(resolve, 1))
  expect(account.removed).toBe(true)
  respond(Response.json({ access_token: "rotated-private-access", expires_in: 3600 }))
  await refresh
  expect(await removal).toEqual([])
  expect(await readdir(value.copyDir)).toEqual([])
  await expect(refreshAccount(account, true)).rejects.toThrow("removed")
  expect(await Bun.file(value.path).text()).not.toContain("rotated-private-access")
})

test("on-demand check saves live quota/reset windows without returning credentials", async () => {
  const account = parseAccountFile("unused", auth())
  globalThis.fetch = Object.assign(
    async () =>
      Response.json({
        plan_type: "plus",
        rate_limit_reset_credits: { available_count: 2 },
        rate_limit: {
          primary_window: { used_percent: 37, reset_at: 1_900_000_000 },
          secondary_window: { used_percent: 18, reset_at: 1_900_100_000 },
        },
      }),
    { preconnect: originalFetch.preconnect },
  )
  let saved: QuotaSnapshot | undefined
  const result = await checkAccountHealth(account, {
    saveQuota: async (_id, _model, snapshot) => {
      saved = snapshot
    },
  })
  expect(result.credentials).toBe("valid")
  expect(result.quota).toBe("updated")
  expect(saved?.windows[0]).toEqual({ name: "primary", usedPercent: 37, resetsAt: 1_900_000_000_000 })
  expect(saved?.availableResets).toBe(2)
  expect(result.snapshot).toEqual(saved)
  expect(JSON.stringify(result)).not.toContain("private-access")
  expect(JSON.stringify(result)).not.toContain("private-refresh")
})

test("rejected live checks never claim valid credentials or return upstream secrets", async () => {
  const account = parseAccountFile("unused", auth())
  globalThis.fetch = Object.assign(async () => new Response("private-access", { status: 401 }), {
    preconnect: originalFetch.preconnect,
  })
  let writes = 0
  const result = await checkAccountHealth(account, {
    saveQuota: async () => {
      writes++
    },
  })
  expect(result.credentials).toBe("error")
  expect(result.quota).toBe("error")
  expect(writes).toBe(0)
  expect(JSON.stringify(result)).not.toContain("private-access")
})

test("source disabled markers are respected on first load", async () => {
  const value = await createFixture()
  await writeFile(join(value.sourceDir, "disabled.json"), JSON.stringify({ ...auth(), disabled: true }))
  const [account] = await value.manager.load()
  assert(account)
  expect(account.disabled).toBe("Disabled in account file")
  expect((await loadAccountsDir(value.copyDir))[0]?.disabled).toBe("Disabled in account file")
})

test("unsafe account IDs in automatic source scanning cannot poison provider maps", async () => {
  const value = await createFixture()
  await Promise.all(
    ["__proto__", "constructor", "prototype"].map((id) =>
      writeFile(join(value.sourceDir, `${id}.json`), JSON.stringify(auth(id))),
    ),
  )
  expect(await value.manager.load()).toEqual([])
  expect(await value.manager.getProviders()).toEqual({ providers: [] })
})

test("migration reuses existing rotated copies rather than stale source credentials", async () => {
  const value = await createFixtureWithSource()
  await mkdir(value.copyDir)
  const legacyCopy = join(value.copyDir, "account.json")
  await writeFile(legacyCopy, JSON.stringify({ ...auth(), access_token: "rotated-existing-token" }))
  const [account] = await value.manager.load()
  assert(account)
  expect(account.filePath).toBe(legacyCopy)
  expect(account.accessToken).toBe("rotated-existing-token")
  expect(await readdir(value.copyDir)).toEqual(["account.json"])
  expect(JSON.parse(await Bun.file(value.path).text()).access_token).toBe("private-access")
})

test("existing live records adopt newer credentials rotated by another host", async () => {
  const value = await createFixtureWithSource()
  const [account] = await value.manager.load()
  assert(account)
  account.models = ["gpt-6.1-sol"]
  await writeFile(
    account.filePath,
    JSON.stringify({
      ...auth(),
      access_token: "host-rotated-access",
      refresh_token: "host-rotated-refresh",
      expires_at: "2100-01-01T00:00:00Z",
    }),
  )
  const [same] = await value.manager.load()
  assert(same)
  expect(same).toBe(account)
  expect(same.accessToken).toBe("host-rotated-access")
  expect(same.refreshToken).toBe("host-rotated-refresh")
  expect(same.models).toEqual(["gpt-6.1-sol"])
  same.inflight = Promise.resolve("in-flight-token")
  await writeFile(
    account.filePath,
    JSON.stringify({ ...auth(), access_token: "later-disk-token", expires_at: "2101-01-01T00:00:00Z" }),
  )
  await value.manager.load()
  expect(account.accessToken).toBe("host-rotated-access")
  same.inflight = undefined
  await value.manager.load()
  expect(account.accessToken).toBe("later-disk-token")
})

test("a copy whose sign-in failed takes new tokens from a fresh sign-in in the source file", async () => {
  const value = await createFixtureWithSource()
  const [account] = await value.manager.load()
  assert(account)
  account.disabled = "token refresh failed (401)"
  account.disabledByAuth = true
  const fresh = { ...auth(), access_token: "fresh-access", refresh_token: "fresh-refresh" }
  await writeFile(value.path, JSON.stringify(fresh))

  const [same] = await value.manager.load()
  expect(same).toBe(account)
  expect(account.refreshToken).toBe("fresh-refresh")
  expect(account.accessToken).toBe("fresh-access")
  expect(account.disabled).toBeUndefined()
  expect(account.disabledByAuth).toBeUndefined()
  expect(JSON.parse(await Bun.file(account.filePath).text()).refresh_token).toBe("fresh-refresh")
  expect(JSON.parse(await Bun.file(value.path).text())).toEqual(fresh)
})

test("a working copy keeps its own tokens when the source signs in again", async () => {
  const value = await createFixtureWithSource()
  const [account] = await value.manager.load()
  assert(account)
  await writeFile(value.path, JSON.stringify({ ...auth(), refresh_token: "other-client-refresh" }))
  await value.manager.load()
  expect(account.refreshToken).toBe("private-refresh")

  // An intentional disable is not an auth failure, so it is not cleared either.
  account.disabled = "Disabled in account file"
  await value.manager.load()
  expect(account.refreshToken).toBe("private-refresh")
  expect(account.disabled).toBe("Disabled in account file")
})

test("a removed account is not brought back by a fresh source sign-in", async () => {
  const value = await createFixtureWithSource()
  const [account] = await value.manager.load()
  assert(account)
  account.disabledByAuth = true
  await value.manager.removeAccount({ accountID: account.id })
  await writeFile(value.path, JSON.stringify({ ...auth(), refresh_token: "fresh-refresh" }))
  expect(await value.manager.load()).toEqual([])
})

test("successful live checks recover transient authentication failures but preserve intentional disables", async () => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ rate_limit: { primary_window: { used_percent: 25 } } }),
    { preconnect: originalFetch.preconnect },
  )
  const transient = parseAccountFile("unused", auth())
  transient.disabled = "token refresh failed (401)"
  transient.disabledByAuth = true
  expect(serializeAccount(transient).disabled).toBeUndefined()
  expect((await checkAccountHealth(transient, { saveQuota: async () => {} })).credentials).toBe("valid")
  expect(transient.disabled).toBeUndefined()
  expect(transient.disabledByAuth).toBeUndefined()
  const intentional = parseAccountFile("unused", { ...auth(), disabled: "token refresh failed (401)" })
  expect((await checkAccountHealth(intentional, { saveQuota: async () => {} })).credentials).toBe("valid")
  expect(intentional.disabled).toBe("token refresh failed (401)")
  expect(serializeAccount(intentional).disabled).toBe("token refresh failed (401)")
})

test("codex browser sign-in saves a local account that can use Codex quota", async () => {
  const value = await createFixture()
  await rm(value.sourceDir, { recursive: true })
  const raw = {
    type: "codex",
    access_token: "codex-access",
    refresh_token: "codex-refresh",
    id_token: "id-token",
    account_id: "acct-1",
    email: "person@example.com",
    plan_type: "plus",
    expired: "2099-01-01T00:00:00Z",
  }
  const saved = await value.manager.saveSignedInAccount(raw)
  expect(saved.created).toBe(true)
  expect(saved.accounts[0]?.source).toBe("cpa")
  expect(saved.accounts[0]?.clientID).toBe("app_EMoamEEZ73f0CkXaXp7hrann")
  expect(saved.accounts[0]?.filePath).toContain("codex-")
})

test("chatgpt plan sign-in saves a local account and skips the codex quota endpoint", async () => {
  const value = await createFixture()
  await rm(value.sourceDir, { recursive: true })
  const raw = {
    access_token: "plan-access",
    refresh_token: "plan-refresh",
    id_token: "id-token",
    client_id: "oaiapp_test",
    account_id: "user-1",
    email: "person@example.com",
    plan_type: "plus",
    expired: "2099-01-01T00:00:00Z",
    ext_agent_host_id: "urn:uuid:11111111-1111-4111-8111-111111111111",
  }
  const saved = await value.manager.saveSignedInAccount(raw)
  expect(saved.created).toBe(true)
  expect(saved.accounts[0]?.source).toBe("siwc")
  expect(saved.accounts[0]?.clientID).toBe("oaiapp_test")
  const again = await value.manager.saveSignedInAccount({ ...raw, access_token: "plan-access-2" })
  expect(again.created).toBe(false)
  expect(again.accounts).toHaveLength(1)
  expect(again.accounts[0]?.accessToken).toBe("plan-access-2")
  globalThis.fetch = Object.assign(
    async () => {
      throw new Error("codex quota should not be called")
    },
    { preconnect: originalFetch.preconnect },
  )
  const health = await checkAccountHealth(again.accounts[0]!, { saveQuota: async () => {} })
  expect(health.credentials).toBe("valid")
  expect(health.quota).toBe("unavailable")
  expect(health.message).toContain("token totals")
  expect(JSON.stringify(health)).not.toContain("plan-access")
})

test("reset credits keep only available records with a usable expiry, soonest first", () => {
  const credits = parseResetCredits({
    credits: [
      { status: "available", title: "  Weekly  ", expires_at: "2030-01-02T00:00:00Z" },
      { status: "available", expires_at: null },
      { status: "available", expires_at: "2030-01-01T00:00:00Z" },
      { status: "redeemed", expires_at: "2030-01-01T00:00:00Z" },
      { status: "available", expires_at: "not a date" },
      { status: "available" },
    ],
  })
  expect(credits).toEqual([
    { title: undefined, expiresAt: Date.parse("2030-01-01T00:00:00Z") },
    { title: "Weekly", expiresAt: Date.parse("2030-01-02T00:00:00Z") },
    { title: undefined, noExpiry: true },
  ])
  expect(parseResetCredits(undefined)).toEqual([])
})
