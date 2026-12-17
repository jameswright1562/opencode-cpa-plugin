import { randomUUID } from "node:crypto"
import { watch } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Model, Plugin, Provider } from "@opencode/plugin"
import { refreshAccount, type AccountRecord } from "./accounts"
import { createAccountManager, checkAccountHealth } from "./accountManagement"
import {
  ACCOUNT_USAGE_TOOL_DESCRIPTION,
  ACCOUNT_USAGE_TOOL_INPUT,
  createAccountUsageReport,
  type AccountUsageInput,
} from "./accountUsage"
import { discoverModels, fetchWhamUsage, setWhamStatusNote, type DiscoveredModel } from "./codex"
import { createProxyHandler } from "./proxy"
import { createPluginLog, logQuotaCheck } from "./pluginLog"
import { Cpa } from "./rpc"
import { createStore, type Store } from "./store"
import { runCodexOAuthSignIn } from "./signIn"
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
    const accountManager = createAccountManager({ storage: ctx.storage, sourceDir: accountsDir, copyDir })
    let accounts: AccountRecord[] = await accountManager.load()
    const bySlug = new Map(accounts.map((a) => [a.slug, a]))
    const catalogs = new Map<string, DiscoveredModel[]>()

    let localToken = (await ctx.storage.get("proxyToken")) as string | undefined
    if (!localToken) {
      localToken = randomUUID()
      await ctx.storage.set("proxyToken", localToken)
    }

    let signInFlight: Promise<unknown> | undefined
    const pluginLog = createPluginLog()
    setWhamStatusNote((status, email) => {
      const message = `wham/usage HTTP ${status} for ${email}`
      if (status >= 400) pluginLog.error(message)
      else pluginLog.info(message)
    })
    let emitEvent: (
      name: "usage.updated" | "account.updated" | "preferences.updated" | "log.added",
      data: object,
    ) => Promise<void> = async () => undefined
    const stopLogEmit = pluginLog.subscribe((line) => {
      void emitEvent("log.added", line)
    })
    const emitUsage = (accountID: string, model: string) => emitEvent("usage.updated", { accountID, model })
    const emitAccount = (accountID: string, state: string) => emitEvent("account.updated", { accountID, state })

    const handler = createProxyHandler({
      getAccount: (slug) => bySlug.get(slug),
      getPolicy: (account) => accountManager.getProvider(account.id),
      store,
      localToken,
      onUsage: (account, event) => void emitUsage(account.id, event.model),
      onQuota: (account) => void emitAccount(account.id, "quota"),
      log: pluginLog,
    })

    let server: ReturnType<typeof Bun.serve> | undefined
    let owned = false
    try {
      server = Bun.serve({ port, hostname: "127.0.0.1", fetch: handler })
      owned = true
    } catch {
      const health = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { authorization: `Bearer ${localToken}` },
      }).catch(() => undefined)
      const data = (await health?.json().catch(() => undefined)) as
        | { plugin?: string; authenticated?: boolean }
        | undefined
      if (data?.plugin !== "cpa" || !data.authenticated) {
        throw new Error(
          `[cpa] port ${port} is used by another process or CPA configuration; restart OpenCode or set a different plugin port`,
        )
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
      providerSettings = new Map(
        (await accountManager.getProviders()).providers.map((provider) => [provider.accountID, provider]),
      )
      await ctx.provider.reload()
    }

    let providerSettings = new Map(
      (await accountManager.getProviders()).providers.map((provider) => [provider.accountID, provider]),
    )
    await ctx.provider.transform((editor) => {
      for (const account of accounts) {
        if (account.disabled) continue
        const provider = providerSettings.get(account.id)
        if (!provider?.enabled) continue
        const catalog = (catalogs.get(account.id) ?? []).filter(
          (model) => !provider.models.length || provider.models.includes(model.id),
        )
        if (catalog.length === 0) continue
        const providerID = slugProviderID(account.slug)
        editor.add({
          info: {
            ...Provider.Info.empty(providerID),
            name: provider.name || `CPA · ${account.email} (${account.planType})`,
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

    async function applyAccounts(next: AccountRecord[]) {
      accounts = next
      for (const id of catalogs.keys()) if (!accounts.some((account) => account.id === id)) catalogs.delete(id)
      bySlug.clear()
      for (const account of accounts) bySlug.set(account.slug, account)
      for (const account of accounts) {
        if (catalogs.has(account.id)) {
          account.models = catalogs.get(account.id)!.map((model) => model.id)
          continue
        }
        if (owned) await discover(account)
        else {
          const detail = await store.modelsDetail(account.id)
          const models = detail.length ? detail : FALLBACK_MODELS
          catalogs.set(account.id, models)
          account.models = models.map((model) => model.id)
        }
      }
      await reloadProviders()
      await emitAccount("", "accounts")
    }

    async function checkAccount(account: AccountRecord, forceRefresh = false) {
      const wasDisabled = account.disabled
      const result = await checkAccountHealth(account, store, { forceRefresh })
      logQuotaCheck(pluginLog, account, result)
      if (wasDisabled !== account.disabled) await reloadProviders()
      await emitAccount(account.id, result.quota === "updated" ? "quota" : "check_failed")
      return result
    }

    async function safeAccounts() {
      return Promise.all(
        accounts.map(async (account) => {
          const provider = await accountManager.getProvider(account.id)
          return {
            id: account.id,
            slug: account.slug,
            email: account.email,
            planType: account.planType,
            disabled: account.disabled || (!provider.enabled ? "Provider disabled in CPA settings" : undefined),
            models: account.models,
            providerModels: account.models.filter(
              (model) => !provider.models.length || provider.models.includes(model),
            ),
            expiresAt: account.expiresAt,
          }
        }),
      )
    }

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "cpa",
        description: "Inspect ChatGPT and Codex accounts, recorded usage, quota snapshots, and request history.",
      })
      editor.add({
        name: "account_usage",
        description: ACCOUNT_USAGE_TOOL_DESCRIPTION,
        input: ACCOUNT_USAGE_TOOL_INPUT,
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const effectiveAccounts = await Promise.all(
            accounts.map(async (account) => {
              const provider = await accountManager.getProvider(account.id)
              return {
                id: account.id,
                slug: account.slug,
                planType: account.planType,
                disabled: account.disabled,
                providerEnabled: provider.enabled,
                models: account.models.filter((model) => !provider.models.length || provider.models.includes(model)),
              }
            }),
          )
          return {
            content: JSON.stringify(
              await createAccountUsageReport({
                accounts: effectiveAccounts,
                store,
                input: (raw ?? {}) as AccountUsageInput,
                refreshQuotas: async () => {
                  const results = []
                  for (const account of accounts) {
                    const provider = await accountManager.getProvider(account.id)
                    if (account.disabled || !provider.enabled) continue
                    const checked = await checkAccount(account)
                    results.push({ accountID: account.id, ok: checked.quota === "updated" })
                  }
                  return results
                },
              }),
              null,
              1,
            ),
          }
        },
      })
      editor.add({
        name: "usage_overview",
        description:
          "Summarize recorded requests, tokens, failures, and estimated costs by model and day. Defaults to the last 7 days.",
        input: { type: "object", additionalProperties: false, properties: { days: { type: "number" } } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = raw as RangeInput | undefined
          return { content: JSON.stringify(await store.overview(daysAgo(input?.days ?? 7), Date.now()), null, 1) }
        },
      })
      editor.add({
        name: "usage_by_account",
        description:
          "Compare recorded requests, tokens, failures, and estimated costs across accounts. Defaults to the last 7 days.",
        input: { type: "object", additionalProperties: false, properties: { days: { type: "number" } } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = raw as RangeInput | undefined
          return { content: JSON.stringify(await store.byAccount(daysAgo(input?.days ?? 7), Date.now()), null, 1) }
        },
      })
      editor.add({
        name: "quota_status",
        description:
          "Read the latest stored quota windows, percentages used, and reset times. Optionally filter by account; this does not fetch a live upstream reading.",
        input: { type: "object", additionalProperties: false, properties: { accountID: { type: "string" } } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = raw as AccountInput | undefined
          return { content: JSON.stringify(await store.latestQuota(input?.accountID), null, 1) }
        },
      })
      editor.add({
        name: "request_events",
        description:
          "Inspect proxied requests from the last 7 days, including model, tokens, latency, and failure status. Supports account, model, and failure filters; returns 20 events by default.",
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
        description:
          "List connected accounts with their IDs, names, emails, plans, status, and available models. Sign-in tokens are never returned.",
        input: { type: "object", additionalProperties: false },
        options: { namespace: "cpa" },
        execute: async () => ({
          content: JSON.stringify(
            (await safeAccounts()).map((account) => ({ ...account, models: account.providerModels })),
            null,
            1,
          ),
        }),
      })
      editor.add({
        name: "account_refresh",
        description:
          "Refresh an account's sign-in credentials and available models. Requires approval; quota snapshots update separately.",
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
        description: "Summarize account usage over the last 7 days and the latest quota snapshots",
        execute: async ({ sessionID, prompt, delivery }) => {
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            text: `Use the cpa account_usage tool to check all accounts, token usage, remaining quotas, and reset times. Summarize the results. ${prompt.text}`,
            delivery,
          })
        },
      })
    })

    const registration = await ctx.rpc.register(Cpa, {
      getManagement: async () => json(await accountManager.getProviders()) as never,
      updateProvider: async (raw: unknown) => {
        const next = await accountManager.updateProvider(raw as Parameters<typeof accountManager.updateProvider>[0])
        await reloadProviders()
        await emitAccount(next.accountID, "provider")
        return json(next) as never
      },
      importAccount: async (raw: unknown) => {
        await applyAccounts(await accountManager.importAccount(raw as { filePath: string }))
        return { imported: true } as never
      },
      signInChatGpt: async () => {
        if (signInFlight) {
          pluginLog.error("Codex sign-in failed: already in progress")
          throw new Error("A Codex sign-in is already in progress.")
        }
        pluginLog.info("Codex sign-in started")
        const run = (async () => {
          try {
            const raw = await runCodexOAuthSignIn()
            const saved = await accountManager.saveSignedInAccount(raw)
            await applyAccounts(saved.accounts)
            pluginLog.info("Codex sign-in succeeded")
            return { signedIn: true, created: saved.created }
          } catch (err) {
            const message = err instanceof Error ? err.message : "Codex sign-in failed"
            pluginLog.error(`Codex sign-in failed: ${message}`)
            throw err
          }
        })()
        signInFlight = run
        try {
          return (await run) as never
        } finally {
          if (signInFlight === run) signInFlight = undefined
        }
      },
      removeAccount: async (raw: unknown) => {
        await applyAccounts(await accountManager.removeAccount(raw as { accountID: string }))
        return { removed: true } as never
      },
      checkAccount: async (raw: unknown) => {
        const input = raw as { accountID: string; forceRefresh?: boolean }
        const account = accounts.find((row) => row.id === input.accountID)
        if (!account) throw new Error("Account not found")
        return json(await checkAccount(account, input.forceRefresh)) as never
      },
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
      accounts: async () => json({ accounts: await safeAccounts() }) as never,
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
      logs: async () => json({ lines: pluginLog.recent() }) as never,
      refreshAccount: async (raw: unknown, context: any) => {
        const input = raw as { accountID: string }
        const account = accounts.find((a) => a.id === input.accountID)
        if (!account) return context.error("not_found", "account not found", { accountID: input.accountID })
        const checked = await checkAccount(account)
        if (checked.credentials === "error" || checked.quota === "error")
          throw new Error(checked.message ?? "Account check failed")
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
    let watchTimer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    let syncing = false
    let managementFingerprint = ""
    async function syncAccounts() {
      if (disposed || syncing) return
      syncing = true
      try {
        const next = await accountManager.load()
        const providers = await accountManager.getProviders()
        const fingerprint = JSON.stringify([
          next.map((account) => [account.id, account.slug, account.disabled]),
          providers,
        ])
        if (!disposed && fingerprint !== managementFingerprint) {
          managementFingerprint = fingerprint
          await applyAccounts(next)
        }
      } catch {
        // Keep the last working state; transient filesystem failures retry next tick.
      } finally {
        syncing = false
      }
    }
    timers.push(setInterval(() => void syncAccounts(), 10_000))
    if (!owned) {
      // Adopter: the owner instance discovers catalogs into KV; mirror them here.
      timers.push(
        setInterval(async () => {
          if (disposed) return
          try {
            let changed = false
            for (const account of accounts) {
              if (disposed) return
              const detail = await store.modelsDetail(account.id)
              if (detail.length > 0 && detail.map((m) => m.id).join() !== account.models.join()) {
                catalogs.set(account.id, detail)
                account.models = detail.map((m) => m.id)
                changed = true
              }
            }
            if (changed && !disposed) await reloadProviders()
          } catch {
            /* Retry catalog mirroring next tick. */
          }
        }, 60_000),
      )
    }
    if (owned) {
      const pollQuota = async () => {
        for (const account of accounts) {
          if (disposed) return
          if (account.disabled) continue
          try {
            if (account.source === "siwc") continue
            const token = await refreshAccount(account)
            const wham = await fetchWhamUsage(account, token)
            if (wham) {
              pluginLog.info(`Quota check for ${account.email}: updated`)
              await store.saveQuota(account.id, undefined, wham.snapshot)
              await emitAccount(account.id, "quota")
            } else pluginLog.error(`Quota check for ${account.email}: error`)
          } catch {
            pluginLog.error(`Quota check for ${account.email}: error`)
          }
        }
      }
      void pollQuota()
      timers.push(setInterval(() => void pollQuota(), 60_000))
      timers.push(
        setInterval(async () => {
          try {
            for (const account of accounts) {
              if (disposed) return
              await discover(account)
            }
            if (!disposed) await reloadProviders()
          } catch {
            /* Retry discovery next tick. */
          }
        }, 15 * 60_000),
      )
      try {
        watcher = watch(accountsDir, () => {
          clearTimeout(watchTimer)
          watchTimer = setTimeout(() => void syncAccounts(), 300)
        })
        watcher.on("error", () => {
          watcher?.close()
          watcher = undefined
        })
      } catch {
        // An account can be imported without an existing source folder. Polling finds later additions.
      }
    }

    pluginLog.info(`CPA loaded (${accounts.length} accounts, proxy ${owned ? "owned" : "adopted"} on :${port})`)
    console.log(`[cpa] loaded (${accounts.length} accounts, proxy ${owned ? "owned" : "adopted"} on :${port})`)
    return () => {
      disposed = true
      clearTimeout(watchTimer)
      for (const timer of timers) clearInterval(timer)
      watcher?.close()
      setWhamStatusNote(undefined)
      stopLogEmit()
      if (owned) server?.stop(true)
      console.log("[cpa] unloaded")
    }
  },
})
