import { randomUUID } from "node:crypto"
import { watch } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Model, Plugin, Provider } from "@opencode/plugin"
import { loadAccountsDir, refreshAccount, type AccountRecord } from "./accounts"
import { discoverModels, fetchWhamUsage, type DiscoveredModel } from "./codex"
import { createProxyHandler } from "./proxy"
import { Cpa } from "./rpc"
import { createStore, type Store } from "./store"
import { createPreferenceStore } from "./preferenceStore"
import type { CpaPreferences } from "./preferences"

const FALLBACK_MODELS: DiscoveredModel[] = [
  { id: "gpt-6.1-sol", contextWindow: 500_000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-6.1-terra", contextWindow: 500_000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-6.1-luna", contextWindow: 272_000, efforts: ["low", "medium", "high", "xhigh", "max"] },
]

const NON_RETRYABLE = ["subscription_sharing_usage_limit_exceeded", "usage_limit_reached", "rate_limit_reached"]

function slugProviderID(slug: string) {
  return Provider.ID.make(`cpa-${slug}`)
}

/** Catalog limits override the Codex backend's understated context_window (272k). */
function catalogLimit(model: DiscoveredModel) {
  if (/^gpt-6/.test(model.id)) return { context: 1_050_000, input: 922_000, output: 128_000 }
  const context = model.contextWindow ?? 272_000
  return { context, input: context, output: 32_000 }
}

function toModelInfo(providerID: Provider.ID, model: DiscoveredModel): Model.Info {
  return {
    ...Model.Info.default(providerID, Model.ID.make(model.id)),
    limit: catalogLimit(model),
    capabilities: { tools: true, freeform: [], input: ["text", "image"], output: ["text"] },
    variants: model.efforts.map((effort) => ({
      id: Model.VariantID.make(effort),
      settings: { reasoningEffort: effort },
    })),
    cost: [],
  }
}

/** RPC outputs are JSON-encoded by the runtime; undefined fields are not JSON values. */
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

type RangeInput = { days?: number }
type AccountInput = { accountID?: string }
type EventsInput = { limit?: number; accountID?: string; model?: string; failed?: boolean }

export default Plugin.define({
  id: "cpa",
  async setup(ctx) {
    const port = typeof ctx.options.port === "number" ? ctx.options.port : 8318
    const accountsDir =
      typeof ctx.options.accountsDir === "string" ? ctx.options.accountsDir : join(homedir(), ".cli-proxy-api")
    const store: Store = createStore(ctx.storage, {
      timeZone: typeof ctx.options.timeZone === "string" ? ctx.options.timeZone : undefined,
    })

    const preferences = createPreferenceStore(ctx.storage)

    const copyDir =
      typeof ctx.options.dataDir === "string"
        ? join(ctx.options.dataDir, "accounts")
        : join(homedir(), ".local", "share", "opencode", "cpa-plugin", "accounts")
    let accounts: AccountRecord[] = await loadAccountsDir(accountsDir, copyDir)
    const bySlug = new Map(accounts.map((a) => [a.slug, a]))
    const catalogs = new Map<string, DiscoveredModel[]>()

    let localToken = (await ctx.storage.get("proxyToken")) as string | undefined
    if (!localToken) {
      localToken = randomUUID()
      await ctx.storage.set("proxyToken", localToken)
    }

    let emitEvent: (
      name: "usage.updated" | "account.updated" | "preferences.updated",
      data: Record<string, string>,
    ) => Promise<void> = async () => undefined
    const emitUsage = (accountID: string, model: string) => emitEvent("usage.updated", { accountID, model })
    const emitAccount = (accountID: string, state: string) => emitEvent("account.updated", { accountID, state })

    const handler = createProxyHandler({
      getAccount: (slug) => bySlug.get(slug),
      store,
      localToken,
      onUsage: (account, event) => void emitUsage(account.id, event.model),
      onQuota: (account) => void emitAccount(account.id, "quota"),
    })

    let server: ReturnType<typeof Bun.serve> | undefined
    let owned = false
    try {
      server = Bun.serve({ port, hostname: "127.0.0.1", fetch: handler })
      owned = true
    } catch {
      const health = await fetch(`http://127.0.0.1:${port}/health`).catch(() => undefined)
      const data = (await health?.json().catch(() => undefined)) as { plugin?: string } | undefined
      if (data?.plugin !== "cpa") {
        throw new Error(`[cpa] port ${port} is taken by another process; set the plugin port option`)
      }
    }

    async function discover(account: AccountRecord): Promise<DiscoveredModel[]> {
      try {
        const token = await refreshAccount(account)
        const found = await discoverModels(account, token)
        if (found.length > 0) {
          for (const model of found)
            await store.setModelSeen(account.id, model.id, "discovery", {
              contextWindow: model.contextWindow,
              efforts: model.efforts,
            })
          catalogs.set(account.id, found)
          account.models = found.map((m) => m.id)
          return found
        }
      } catch (err) {
        console.log(`[cpa] discovery failed for ${account.slug}: ${err instanceof Error ? err.message : String(err)}`)
      }
      const cached = await store.modelsFor(account.id)
      if (cached.length > 0) {
        const models = cached.map((id) => ({ id, efforts: [] }))
        catalogs.set(account.id, models)
        account.models = cached
        return models
      }
      catalogs.set(account.id, FALLBACK_MODELS)
      account.models = FALLBACK_MODELS.map((m) => m.id)
      return FALLBACK_MODELS
    }

    for (const account of accounts) {
      if (owned) await discover(account)
      else {
        const detail = await store.modelsDetail(account.id)
        if (detail.length > 0) {
          catalogs.set(account.id, detail)
          account.models = detail.map((m) => m.id)
        } else {
          catalogs.set(account.id, FALLBACK_MODELS)
          account.models = FALLBACK_MODELS.map((m) => m.id)
        }
      }
    }

    async function reloadProviders() {
      await ctx.provider.reload()
    }

    await ctx.provider.transform((editor) => {
      for (const account of accounts) {
        if (account.disabled) continue
        const catalog = catalogs.get(account.id) ?? []
        if (catalog.length === 0) continue
        const providerID = slugProviderID(account.slug)
        editor.add({
          info: {
            ...Provider.Info.empty(providerID),
            name: `CPA · ${account.email} (${account.planType})`,
            package: "@opencode/ai/providers/openai-compatible/responses",
            settings: { baseURL: `http://127.0.0.1:${port}/v1/acct/${account.slug}`, apiKey: localToken },
          },
          models: catalog.map((model) => toModelInfo(providerID, model)),
        })
      }
    })

    await ctx.model.transform((editor) => {
      for (const account of accounts) {
        for (const model of editor.list(`cpa-${account.slug}`)) model.cost = []
      }
    })

    await ctx.session.hook("model.request", (event) => {
      if (!event.model.providerID.startsWith("cpa-")) return
      event.headers["session-id"] = event.sessionID
      event.headers["thread-id"] = event.sessionID
    })

    await ctx.session.hook("retry", (event) => {
      if (event.error.status === 429 || NON_RETRYABLE.some((code) => event.error.message.includes(code))) {
        event.decision = { retry: false }
      }
    })

    const daysAgo = (days: number) => Date.now() - days * 86_400_000

    await ctx.tool.transform((editor) => {
      editor.namespace({ name: "cpa", description: "CPA pooled-account usage, quotas and request events" })
      editor.add({
        name: "usage_overview",
        description: "Token usage totals and per-model breakdown for a recent range (days).",
        input: { type: "object", additionalProperties: false, properties: { days: { type: "number" } } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = raw as RangeInput | undefined
          return { content: JSON.stringify(await store.overview(daysAgo(input?.days ?? 7), Date.now()), null, 1) }
        },
      })
      editor.add({
        name: "usage_by_account",
        description: "Token usage totals grouped by CPA/OpenAI account for a recent range (days).",
        input: { type: "object", additionalProperties: false, properties: { days: { type: "number" } } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = raw as RangeInput | undefined
          return { content: JSON.stringify(await store.byAccount(daysAgo(input?.days ?? 7), Date.now()), null, 1) }
        },
      })
      editor.add({
        name: "quota_status",
        description: "Latest Codex quota windows (5h/weekly and per-model) per account.",
        input: { type: "object", additionalProperties: false, properties: { accountID: { type: "string" } } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = raw as AccountInput | undefined
          return { content: JSON.stringify(await store.latestQuota(input?.accountID), null, 1) }
        },
      })
      editor.add({
        name: "request_events",
        description: "Recent proxied request events (model, tokens, latency, status).",
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            limit: { type: "number" },
            accountID: { type: "string" },
            model: { type: "string" },
            failed: { type: "boolean" },
          },
        },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = (raw ?? {}) as EventsInput
          return {
            content: JSON.stringify(
              await store.latestEvents({ from: daysAgo(7), to: Date.now(), ...input, limit: input.limit ?? 20 }),
              null,
              1,
            ),
          }
        },
      })
      editor.add({
        name: "accounts_list",
        description: "Configured CPA accounts: email, plan, state and available models (never tokens).",
        input: { type: "object", additionalProperties: false },
        options: { namespace: "cpa" },
        execute: async () => ({
          content: JSON.stringify(
            accounts.map((a) => ({
              id: a.id,
              slug: a.slug,
              email: a.email,
              planType: a.planType,
              disabled: a.disabled,
              models: a.models,
            })),
            null,
            1,
          ),
        }),
      })
      editor.add({
        name: "account_refresh",
        description: "Force-refresh an account's OAuth tokens and quota. Requires approval.",
        input: {
          type: "object",
          required: ["accountID"],
          additionalProperties: false,
          properties: { accountID: { type: "string" } },
        },
        options: { namespace: "cpa" },
        execute: async (raw: unknown, context: any) => {
          const input = raw as { accountID: string }
          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            source: { type: "tool", messageID: context.messageID, id: context.id },
            action: "cpa.account.refresh",
            resources: [input.accountID],
            save: [input.accountID],
          })
          const account = accounts.find((a) => a.id === input.accountID)
          if (!account) return { content: `unknown account ${input.accountID}` }
          await refreshAccount(account, true)
          await discover(account)
          await reloadProviders()
          return { content: `refreshed ${account.email}; models: ${account.models.join(", ")}` }
        },
      })
    })

    await ctx.command.transform((editor) => {
      editor.add({
        name: "cpa-report",
        description: "Summarize CPA usage and quota for the last 7 days",
        execute: async ({ sessionID, prompt, delivery }) => {
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            text: "Use the cpa usage_overview, usage_by_account and quota_status tools and summarize my CPA/OpenAI account usage and remaining quotas. ${prompt.text}",
            delivery,
          })
        },
      })
    })

    const registration = await ctx.rpc.register(Cpa, {
      overview: async (raw: unknown) => {
        const input = (raw ?? {}) as { from?: string; to?: string; range?: CpaPreferences["range"] }
        if (input.range)
          return json(await store.overviewForDays(input.range === "today" ? 1 : input.range === "7d" ? 7 : 30)) as never
        return json(
          await store.overview(
            input.from ? Date.parse(input.from) : daysAgo(7),
            input.to ? Date.parse(input.to) : Date.now(),
          ),
        ) as never
      },
      accounts: async () =>
        json({
          accounts: accounts.map((a) => ({
            id: a.id,
            slug: a.slug,
            email: a.email,
            planType: a.planType,
            disabled: a.disabled,
            models: a.models,
            expiresAt: a.expiresAt,
          })),
        }) as never,
      quota: async (raw: unknown, context: any) => {
        const input = (raw ?? {}) as AccountInput
        if (input.accountID && !accounts.some((a) => a.id === input.accountID)) {
          return context.error("not_found", "account not found", { accountID: input.accountID })
        }
        return json({ snapshots: await store.latestQuota(input.accountID) }) as never
      },
      requestEvents: async (raw: unknown) => {
        const input = (raw ?? {}) as EventsInput
        return json(
          await store.latestEvents({
            from: daysAgo(7),
            to: Date.now(),
            ...input,
            limit: input.limit ?? 50,
          }),
        ) as never
      },
      refreshAccount: async (raw: unknown, context: any) => {
        const input = raw as { accountID: string }
        const account = accounts.find((a) => a.id === input.accountID)
        if (!account) return context.error("not_found", "account not found", { accountID: input.accountID })
        await refreshAccount(account, true)
        await discover(account)
        await reloadProviders()
        await emitAccount(account.id, "refreshed")
        return { accountID: account.id, email: account.email, models: account.models } as never
      },
      quotaHistory: async (raw: unknown) => {
        const input = (raw ?? {}) as { accountID?: string; model?: string; limit?: number }
        return json({ snapshots: await store.quotaHistory(input.accountID, input.model, input.limit ?? 100) }) as never
      },
      setPrice: async (raw: unknown) => {
        const input = raw as { model: string; inputPer1M?: number; outputPer1M?: number; cacheReadPer1M?: number }
        const prev = (await store.getPrice(input.model)) ?? { inputPer1M: 0, outputPer1M: 0, cacheReadPer1M: 0 }
        const next = {
          inputPer1M: input.inputPer1M ?? prev.inputPer1M,
          outputPer1M: input.outputPer1M ?? prev.outputPer1M,
          cacheReadPer1M: input.cacheReadPer1M ?? prev.cacheReadPer1M,
        }
        await store.setPrice(input.model, next)
        return { model: input.model, ...next } as never
      },
      getPreferences: async () => json(await preferences.get()) as never,
      updatePreferences: async (raw: unknown) => {
        const next = await preferences.update(raw as Partial<CpaPreferences>)
        await emitEvent("preferences.updated", {})
        return json(next) as never
      },

      setQuotaDisplay: async (raw: unknown) => {
        const input = raw as {
          quotaDisplay: CpaPreferences["quotaDisplay"]
        }

        const next = await preferences.setQuotaDisplay(input.quotaDisplay)

        await emitEvent("preferences.updated", {})

        return json(next) as never
      },
    })
    emitEvent = (name, data) => registration.events.emit(name, data as never)

    const timers: ReturnType<typeof setInterval>[] = []
    let watcher: ReturnType<typeof watch> | undefined
    if (!owned) {
      // Adopter: the owner instance discovers catalogs into KV; mirror them here.
      timers.push(
        setInterval(async () => {
          let changed = false
          for (const account of accounts) {
            const detail = await store.modelsDetail(account.id)
            if (detail.length > 0 && detail.map((m) => m.id).join() !== account.models.join()) {
              catalogs.set(account.id, detail)
              account.models = detail.map((m) => m.id)
              changed = true
            }
          }
          if (changed) await reloadProviders()
        }, 60_000),
      )
    }
    if (owned) {
      const pollQuota = async () => {
        for (const account of accounts) {
          if (account.disabled) continue
          try {
            const token = await refreshAccount(account)
            const wham = await fetchWhamUsage(account, token)
            if (wham) {
              await store.saveQuota(account.id, undefined, wham.snapshot)
              await emitAccount(account.id, "quota")
            }
          } catch {
            // next tick retries
          }
        }
      }
      void pollQuota()
      timers.push(setInterval(() => void pollQuota(), 60_000))
      timers.push(
        setInterval(async () => {
          for (const account of accounts) await discover(account)
          await reloadProviders()
        }, 15 * 60_000),
      )
      let watchTimer: ReturnType<typeof setTimeout> | undefined
      watcher = watch(accountsDir, () => {
        clearTimeout(watchTimer)
        watchTimer = setTimeout(async () => {
          const fresh = await loadAccountsDir(accountsDir, copyDir)
          accounts = fresh.map((next) => {
            const prev = bySlug.get(next.slug)
            if (prev) next.models = prev.models
            return next
          })
          bySlug.clear()
          for (const account of accounts) bySlug.set(account.slug, account)
          for (const account of accounts) if (!catalogs.has(account.id)) await discover(account)
          await reloadProviders()
        }, 300)
      })
    }

    console.log(`[cpa] loaded (${accounts.length} accounts, proxy ${owned ? "owned" : "adopted"} on :${port})`)
    return () => {
      for (const timer of timers) clearInterval(timer)
      watcher?.close()
      if (owned) server?.stop(true)
      console.log("[cpa] unloaded")
    }
  },
})
