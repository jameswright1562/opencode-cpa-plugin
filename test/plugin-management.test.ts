import type { CpaRpcMethod, CpaRpcInput, CpaRpcOutput } from "../src/rpc"
import assert from "node:assert/strict"
import { expect, test } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../src/index"
import { quotaSourcesDir } from "../src/quotaSource"
import type { StorageLike } from "../src/store"

type ProviderEntry = {
  info: { id: string; name: string; package: string; settings: { baseURL: string } }
  models: { id: string }[]
}
type ProviderEditor = { add(entry: ProviderEntry): void; get(providerID: string): undefined }
type RpcHandler = (input?: unknown, context?: unknown) => Promise<unknown>
type AgentTool = {
  name: string
  execute(input: unknown, context: { signal: AbortSignal }): Promise<{ content: string }>
}
const toolContext = { signal: new AbortController().signal }

function memoryStorage() {
  const values = new Map<string, unknown>()
  const storage: StorageLike = {
    get: async (key) => structuredClone(values.get(key)),
    set: async (key, value) => {
      values.set(key, structuredClone(value))
    },
    remove: async (key) => {
      values.delete(key)
    },
    scan: async ({ prefix, after, limit = 1000 }) => {
      const keys = [...values.keys()].filter((key) => key.startsWith(prefix) && (!after || key > after)).toSorted()
      const page = keys.slice(0, limit)
      return {
        entries: page.map((key) => ({ key, value: structuredClone(values.get(key)) })),
        next: keys.length > page.length ? page.at(-1) : undefined,
      }
    },
  }
  return storage
}

const authFile = (id: string, email: string) => ({
  account_id: id,
  email,
  plan_type: "plus",
  access_token: `FAKE-ACCESS-${id}`,
  refresh_token: `FAKE-REFRESH-${id}`,
  expires_at: "2099-01-01T00:00:00Z",
})

test("actual plugin setup wires synchronous providers, management RPCs, live checks and safe agent account selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "cpa-plugin-integration-"))
  const originalFetch = globalThis.fetch
  // Keeps the test away from the quota file a real OpenCode on this machine is using.
  const originalState = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = join(root, "state")
  const quotaSource = join(quotaSourcesDir(), "cpa.json")
  let dispose: (() => Promise<void>) | undefined
  try {
    await mkdir(quotaSourcesDir(), { recursive: true })
    const sourceDir = join(root, "source")
    await mkdir(sourceDir)
    const firstPath = join(sourceDir, "first.json")
    const secondPath = join(root, "second.json")
    const firstAuth = authFile("one", "first@example.test")
    await writeFile(firstPath, JSON.stringify(firstAuth))
    await writeFile(secondPath, JSON.stringify(authFile("two", "second@example.test")))
    const ephemeral = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("test") })
    const port = ephemeral.port
    ephemeral.stop(true)
    let usedPercent = 23
    let quotaRejected = false
    let quotaCalls = 0
    const unexpectedRequests: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.startsWith("https://chatgpt.com/backend-api/codex/models?")) {
        return Response.json({
          models: ["gpt-small", "gpt-large"].map((slug) => ({
            slug,
            visibility: "list",
            supported_in_api: true,
            supported_reasoning_levels: [{ effort: "medium" }],
          })),
        })
      }
      if (url === "https://chatgpt.com/backend-api/wham/usage") {
        quotaCalls += 1
        if (quotaRejected) return new Response("FAKE-ACCESS-one upstream detail", { status: 401 })
        return Response.json({
          plan_type: "plus",
          rate_limit: {
            primary_window: { used_percent: usedPercent, reset_at: Math.floor(Date.now() / 1000) + 3600 },
            secondary_window: { used_percent: 10, reset_at: Math.floor(Date.now() / 1000) + 86_400 },
          },
        })
      }
      unexpectedRequests.push(url)
      throw new Error("Unexpected network request in isolated plugin test")
    }) as typeof fetch

    const storage = memoryStorage()
    let providers: ProviderEntry[] = []
    let reloads = 0
    const hooks = new Map<string, (event: unknown) => void>()
    let providerTransform: ((editor: ProviderEditor) => unknown) | undefined
    const transformViolations: string[] = []
    const runProviderTransform = () => {
      providers = []
      let active = true
      const result = providerTransform?.({
        get: () => undefined,
        add: (entry) => {
          if (!active) transformViolations.push("provider added after transform returned")
          providers.push(entry)
        },
      })
      active = false
      if (result !== undefined) transformViolations.push("provider transform returned a promise or other value")
    }
    let handlers: Record<string, RpcHandler> = {}
    const agentTools = new Map<string, AgentTool>()
    const emitted: { name: string; data: unknown }[] = []
    const context = {
      options: { accountsDir: sourceDir, dataDir: join(root, "data"), port, timeZone: "UTC" },
      storage,
      provider: {
        transform: (callback: (editor: ProviderEditor) => unknown) => {
          providerTransform = callback
          runProviderTransform()
        },
        reload: async () => {
          reloads++
          runProviderTransform()
        },
      },
      model: {
        transform: (callback: (editor: { list(id: string): unknown[] }) => unknown) => callback({ list: () => [] }),
      },
      session: {
        hook: async (name: string, fn: (event: unknown) => void) => hooks.set(name, fn),
        prompt: async () => {},
      },
      tool: {
        transform: (callback: (editor: { namespace(value: unknown): void; add(tool: AgentTool): void }) => unknown) =>
          callback({
            namespace: () => {},
            add: (tool) => {
              agentTools.set(tool.name, tool)
            },
          }),
      },
      command: {
        transform: (callback: (editor: { add(value: unknown): void }) => unknown) => callback({ add: () => {} }),
      },
      permission: { assert: async () => {} },
      rpc: {
        register: async (_schema: unknown, methods: Record<string, RpcHandler>) => {
          handlers = methods
          return {
            events: {
              emit: async (name: string, data: unknown) => {
                emitted.push({ name, data })
              },
            },
          }
        },
      },
    }
    dispose = await (plugin as unknown as { setup(ctx: unknown): Promise<() => Promise<void>> }).setup(context)
    const rpc = async <M extends CpaRpcMethod>(name: M, input: CpaRpcInput<M>): Promise<CpaRpcOutput<M>> => {
      expect(handlers[name]).toBeDefined()
      const handler = handlers[name]
      assert(handler)
      return (await handler(input, {
        error: (code: string) => {
          throw new Error(code)
        },
      })) as CpaRpcOutput<M>
    }
    expect(transformViolations).toEqual([])
    const retry = hooks.get("retry")
    assert(retry)
    for (const providerID of ["anthropic", "openai", "cpa-first"]) {
      const event = {
        model: { providerID },
        error: { status: 429, message: "rate_limit_reached" },
        decision: { retry: true, delay: 500 },
      }
      retry(event)
      expect(event.decision.retry).toBe(providerID !== "cpa-first")
      if (providerID !== "cpa-first") expect(event.decision.delay).toBe(500)
    }
    await rpc("updateProvider", { accountID: "one", enabled: true })
    expect(reloads).toBe(0)
    expect(providers).toHaveLength(1)
    expect(providers[0]?.info.id).toBe("cpa-first")
    expect(providers[0]?.info.package).toBe("@opencode/ai/providers/openai/responses")
    expect(providers[0]?.info.settings.baseURL).toBe(`http://127.0.0.1:${port}/v1/acct/first`)
    expect(providers[0]?.models.map((model) => model.id)).toEqual(["gpt-small", "gpt-large"])
    expect((await rpc("getManagement", {})).providers).toEqual([
      { accountID: "one", name: "", enabled: true, models: [] },
    ])

    await rpc("updateProvider", { accountID: "one", name: "Work account", models: ["gpt-small"] })
    expect(reloads).toBe(1)
    expect(providers[0]?.info.name).toBe("Work account")
    expect(providers[0]?.models.map((model) => model.id)).toEqual(["gpt-small"])
    await rpc("updateProvider", { accountID: "one", enabled: false })
    expect(providers).toEqual([])
    expect((await rpc("accounts", {})).accounts[0]?.disabled).toBe("Provider disabled in CPA settings")
    await rpc("updateProvider", { accountID: "one", enabled: true })
    expect(providers).toHaveLength(1)

    expect(await rpc("importAccount", { filePath: secondPath })).toEqual({ imported: true })
    expect((await rpc("getManagement", {})).providers.map((entry) => entry.accountID).toSorted()).toEqual([
      "one",
      "two",
    ])
    expect(providers.map((entry) => entry.info.id).toSorted()).toEqual(["cpa-first", "cpa-second"])
    expect(await rpc("removeAccount", { accountID: "one" })).toEqual({ removed: true })
    expect((await rpc("accounts", {})).accounts.map((entry) => entry.id)).toEqual(["two"])
    expect(providers.map((entry) => entry.info.id)).toEqual(["cpa-second"])
    expect(await Bun.file(firstPath).json()).toEqual(firstAuth)
    expect(await rpc("importAccount", { filePath: firstPath })).toEqual({ imported: true })
    expect((await rpc("accounts", {})).accounts.find((entry) => entry.id === "one")?.slug).toBe("first")
    expect(providers.find((entry) => entry.info.id === "cpa-first")?.info.name).toBe("Work account")

    usedPercent = 41
    const check = await rpc("checkAccount", { accountID: "one" })
    expect(check.credentials).toBe("valid")
    expect(check.quota).toBe("updated")
    expect(check.snapshot?.windows[0]?.usedPercent).toBe(41)
    expect(JSON.stringify(check)).not.toContain("FAKE-ACCESS")
    const tool = agentTools.get("account_usage")
    expect(tool).toBeDefined()
    const before = quotaCalls
    const selection = await tool!.execute({ model: "gpt-small" }, toolContext)
    const report = JSON.parse(selection.content) as {
      accounts: { accountID: string; eligible: boolean; selectedModelID: string; quota: { refreshStatus: string } }[]
      recommendation: { modelID: string } | null
    }
    expect(quotaCalls).toBeGreaterThan(before)
    const stopped = new AbortController()
    stopped.abort()
    const beforeStop = quotaCalls
    await tool!.execute({ model: "gpt-small", refresh: true }, { signal: stopped.signal })
    expect(quotaCalls).toBe(beforeStop)
    expect(report.accounts).toHaveLength(2)
    expect(report.accounts.every((entry) => entry.eligible && entry.quota.refreshStatus === "updated")).toBe(true)
    expect(report.accounts.find((entry) => entry.accountID === "one")?.selectedModelID).toBe("cpa-first/gpt-small")
    expect(report.recommendation?.modelID).toMatch(/^cpa-(first|second)\/gpt-small$/)
    expect(selection.content).not.toContain("FAKE-ACCESS")
    expect(selection.content).not.toContain("FAKE-REFRESH")
    expect(selection.content).not.toContain("@example.test")
    expect(selection.content).not.toContain((await storage.get("proxyToken")) as string)

    await rpc("updatePreferences", { quotaDisplay: "remaining" })
    const preferencesBeforeRestart = await rpc("getPreferences", {})
    expect(await rpc("restartServer", {})).toEqual({ restarted: true })
    expect(await rpc("getPreferences", {})).toEqual(preferencesBeforeRestart)
    expect(providers.find((entry) => entry.info.id === "cpa-first")?.info.name).toBe("Work account")
    expect(providers.find((entry) => entry.info.id === "cpa-first")?.models.map((model) => model.id)).toEqual([
      "gpt-small",
    ])

    quotaRejected = true
    const rejected = await rpc("checkAccount", { accountID: "one" })
    expect(rejected.credentials).toBe("error")
    expect(rejected.quota).toBe("error")
    expect(JSON.stringify(rejected)).not.toContain("upstream detail")
    expect(
      (JSON.parse((await tool!.execute({ model: "gpt-small" }, toolContext)).content) as { recommendation: unknown })
        .recommendation,
    ).toBeNull()
    expect(emitted.some((event) => event.name === "account.updated")).toBe(true)
    expect(transformViolations).toEqual([])
    expect(unexpectedRequests).toEqual([])

    await dispose()
    dispose = undefined
    const shared = await Bun.file(quotaSource).text()
    const accounts = (JSON.parse(shared) as { accounts: { id: string; rows: { percentRemaining: number }[] }[] })
      .accounts
    expect(accounts.map((entry) => entry.id).toSorted()).toEqual(["first", "second"])
    expect(accounts.find((entry) => entry.id === "first")?.rows.map((row) => row.percentRemaining)).toEqual([59, 90])
    expect(shared).not.toContain("FAKE-")
    expect(shared).not.toContain("@example.test")
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
    if (originalState === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = originalState
    await rm(root, { recursive: true, force: true })
  }
})
