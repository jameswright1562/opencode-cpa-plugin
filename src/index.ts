import { randomUUID } from "node:crypto"
import { watch } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { Plugin, Provider } from "@opencode/plugin"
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
import { createCpaServer } from "./cpaServer"
import { createPluginLog, logQuotaCheck } from "./pluginLog"
import { Cpa, type CpaRpcEvent } from "./rpc"
import { createStore, type Store } from "./store"
import { runCodexOAuthSignIn } from "./signIn"
import { createPreferenceStore } from "./preferenceStore"
import { publishQuotaSource } from "./quotaSource"
import { dropUndefined } from "./json"
import { agentEvent, DAYS_INPUT, EVENT_LIMIT_INPUT, readDays, readEventLimit } from "./toolOutput"
import { formatAgentReport } from "./report"
import { oneAtATime, parseTime } from "./schedule"
import { CATALOG_PROVIDER_ID, DEFAULT_CONTEXT_LIMIT, readContextLimit, toModelInfo } from "./modelInfo"
import {
  createVideoReader,
  readVideoMaxBytes,
  readVideoViewInput,
  VIDEO_TOOL_ID,
  VIDEO_VIEW_DESCRIPTION,
  VIDEO_VIEW_INPUT,
  VideoAuthError,
} from "./video"

/** Used only when discovery fails and nothing is cached. Limits and inputs come from the catalog either way. */
const FALLBACK_MODELS: DiscoveredModel[] = [
  { id: "gpt-6.3-astra", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-6.2-sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-6-luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
]

/** Wrap every RPC handler so its result is strict JSON (see `dropUndefined`). */
function sanitizeRpc<H extends { readonly [name: string]: (...args: never[]) => Promise<unknown> }>(handlers: H): H {
  const wrapped = Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      async (...args: never[]) => dropUndefined(await handler(...args)),
    ]),
  )
  return wrapped as H
}

const daysAgo = (days: number) => Date.now() - days * 86_400_000

/** Request events are dropped after 30 days. Daily totals are kept, so the dashboard periods are unaffected. */
const EVENT_RETENTION_MS = 30 * 86_400_000
/** Quota history is dropped after 7 days. Each account's latest reading is kept. */
const QUOTA_HISTORY_MS = 7 * 86_400_000
const PRUNE_EVERY_MS = 60 * 60_000

/** Added to the system prompt of models that can use the video tool. */
const VIDEO_SYSTEM_NOTE =
  "Video: OpenCode cannot attach video files to you directly. When a message shows 'Attached file: <path>' for a " +
  "video, or the user points you at an MP4 or WebM file, watch it with the cpa_video_view tool. Do not extract " +
  "frames or audio with ffmpeg or shell commands, and do not tell the user video is unsupported."

const NON_RETRYABLE = ["subscription_sharing_usage_limit_exceeded", "usage_limit_reached", "rate_limit_reached"]

function slugProviderID(slug: string) {
  return Provider.ID.make(`cpa-${slug}`)
}

type AccountInput = { accountID?: string }
type EventsInput = { limit?: unknown; accountID?: string; model?: string; failed?: boolean }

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
    const contextLimit = readContextLimit(ctx.options.contextLimit)
    if (ctx.options.contextLimit !== undefined && ctx.options.contextLimit !== contextLimit)
      pluginLog.error(`Ignoring contextLimit option: use a whole number of tokens. Using ${DEFAULT_CONTEXT_LIMIT}.`)
    const videoMaxBytes = readVideoMaxBytes(ctx.options.videoMaxBytes)
    if (ctx.options.videoMaxBytes !== undefined && videoMaxBytes === undefined)
      pluginLog.error("Ignoring videoMaxBytes option: use a whole number of bytes. Videos have no size limit.")
    const videoReader = createVideoReader({ storage: ctx.storage, maxBytes: videoMaxBytes })
    /** `providerID/modelID` → the audio and video inputs that model takes. Rebuilt with the providers. */
    const modelMedia = new Map<string, string[]>()
    const canWatchVideo = (providerID: string, modelID: string) =>
      modelMedia.get(`${providerID}/${modelID}`)?.includes("video") ?? false
    setWhamStatusNote((status, email) => {
      const message = `wham/usage HTTP ${status} for ${email}`
      if (status >= 400) pluginLog.error(message)
      else pluginLog.info(message)
    })
    let registeredEvents: { emit(...event: CpaRpcEvent): Promise<void> } | undefined
    const emitEvent = (...event: CpaRpcEvent) => registeredEvents?.emit(...event)
    const stopLogEmit = pluginLog.subscribe((line) => {
      void emitEvent("log.added", line)
    })
    const emitUsage = (accountID: string, model: string) => emitEvent("usage.updated", { accountID, model })
    const emitAccount = (accountID: string, state: string) => {
      publishQuota()
      return emitEvent("account.updated", { accountID, state })
    }

    // One write at a time, so an older reading never replaces a newer one.
    let quotaPublish = Promise.resolve()
    function publishQuota() {
      quotaPublish = quotaPublish
        .then(async () => {
          await publishQuotaSource(await safeAccounts(), await store.latestQuota())
        })
        .catch(() => {
          pluginLog.error("Could not share quota with OpenCode Quota")
        })
    }

    const handler = createProxyHandler({
      getAccount: (slug) => bySlug.get(slug),
      getPolicy: (account) => accountManager.getProvider(account.id),
      store,
      localToken,
      onUsage: (account, event) => void emitUsage(account.id, event.model),
      onQuota: (account) => void emitAccount(account.id, "quota"),
      log: pluginLog,
    })

    const service = createCpaServer({
      port,
      localToken,
      fetch: handler,
      startBackground,
      assertRestartAllowed: () => {
        if (signInFlight) throw new Error("A Codex sign-in is in progress.")
      },
      reloadAccounts: async () => {
        catalogs.clear()
        await applyAccounts(await accountManager.load())
      },
    })
    await service.start()

    async function discover(account: AccountRecord): Promise<DiscoveredModel[]> {
      try {
        const token = await refreshAccount(account)
        const found = await discoverModels(account, token)
        if (found.length > 0) {
          await Promise.all(
            found.map((model) =>
              store.setModelSeen(account.id, model.id, "discovery", {
                contextWindow: model.contextWindow,
                efforts: model.efforts,
              }),
            ),
          )
          catalogs.set(account.id, found)
          account.models = found.map((m) => m.id)
          return found
        }
      } catch (err) {
        console.log(`[cpa] discovery failed for ${account.slug}: ${err instanceof Error ? err.message : String(err)}`)
      }
      const models = catalogs.get(account.id) ?? (await store.modelsDetail(account.id))
      if (models.length > 0) {
        catalogs.set(account.id, models)
        account.models = models.map((model) => model.id)
        return models
      }
      catalogs.set(account.id, FALLBACK_MODELS)
      account.models = FALLBACK_MODELS.map((m) => m.id)
      return FALLBACK_MODELS
    }

    /* oxlint-disable no-await-in-loop -- Account discovery, credential refresh, and quota writes run in order. */
    for (const account of accounts) {
      if (service.owned()) await discover(account)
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
    /* oxlint-enable no-await-in-loop */

    function providerFingerprint() {
      return JSON.stringify(
        accounts.map((account) => [
          account.id,
          account.slug,
          account.email,
          account.planType,
          account.disabled,
          providerSettings.get(account.id),
          catalogs.get(account.id),
        ]),
      )
    }

    async function reloadProviders() {
      providerSettings = new Map(
        (await accountManager.getProviders()).providers.map((provider) => [provider.accountID, provider]),
      )
      const next = providerFingerprint()
      if (next === publishedProviders) return
      await ctx.provider.reload()
      publishedProviders = next
    }

    let providerSettings = new Map(
      (await accountManager.getProviders()).providers.map((provider) => [provider.accountID, provider]),
    )
    let publishedProviders = providerFingerprint()
    await ctx.provider.transform((editor) => {
      const catalogModels = editor.get(CATALOG_PROVIDER_ID)?.models
      modelMedia.clear()
      for (const account of accounts) {
        if (account.disabled) continue
        const provider = providerSettings.get(account.id)
        if (!provider?.enabled) continue
        const catalog = (catalogs.get(account.id) ?? []).filter(
          (model) => !provider.models.length || provider.models.includes(model.id),
        )
        if (catalog.length === 0) continue
        const providerID = slugProviderID(account.slug)
        const route = account.source === "siwc" ? "plan" : "codex"
        const models = catalog.map((model) =>
          toModelInfo(providerID, { model, catalog: catalogModels?.get(model.id), contextLimit, route }),
        )
        for (const model of models) {
          // Hosted video reads use the Codex sign-in, so plan accounts never get video.
          const media = model.capabilities.input.filter(
            (input) => input === "audio" || (input === "video" && route === "codex"),
          )
          if (media.length) modelMedia.set(`${providerID}/${model.id}`, media)
        }
        editor.add({
          info: {
            ...Provider.Info.empty(providerID),
            name: provider.name || `CPA · ${account.email} (${account.planType})`,
            package: "@opencode/ai/providers/openai/responses",
            settings: { baseURL: `http://127.0.0.1:${port}/v1/acct/${account.slug}`, apiKey: localToken },
          },
          models,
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
      if (!event.model.providerID.startsWith("cpa-")) return
      if (event.error.status === 429 || NON_RETRYABLE.some((code) => event.error.message.includes(code))) {
        event.decision = { retry: false }
      }
    })

    // The video tool only works on CPA models that watch video. Elsewhere it would only cost schema tokens.
    // OpenCode replaces a video attachment with its path and an error, so video models get a note pointing at the
    // tool instead of improvising with ffmpeg. Every request kind gets the same tools and note so the cache is shared.
    const applyVideoTool = (event: {
      model: { providerID: string; id: string }
      tools: Record<string, unknown>
      system: { type: "text"; text: string }[]
    }) => {
      if (canWatchVideo(event.model.providerID, event.model.id))
        event.system.push({ type: "text", text: VIDEO_SYSTEM_NOTE })
      else delete event.tools[VIDEO_TOOL_ID]
    }
    await Promise.all(
      (["context", "compaction", "generate"] as const).map((kind) => ctx.session.hook(kind, applyVideoTool)),
    )

    /** The CPA account behind the session's selected model, if it can read video. */
    async function videoAccount(sessionID: string) {
      const session = await ctx.session.get({ sessionID })
      const providerID = session.model?.providerID
      const account = providerID?.startsWith("cpa-") ? bySlug.get(providerID.slice("cpa-".length)) : undefined
      if (!account || account.source === "siwc")
        throw new Error("cpa_video_view needs the session to use a CPA Codex model such as gpt-6.3-astra")
      if (account.disabled) throw new Error(`This CPA account is disabled: ${account.disabled}`)
      return { account, directory: session.location.directory }
    }

    async function applyAccounts(next: AccountRecord[]) {
      accounts = next
      for (const id of catalogs.keys()) if (!accounts.some((account) => account.id === id)) catalogs.delete(id)
      bySlug.clear()
      for (const account of accounts) bySlug.set(account.slug, account)
      /* oxlint-disable no-await-in-loop -- Account discovery, credential refresh, and quota writes run in order. */
      for (const account of accounts) {
        if (catalogs.has(account.id)) {
          account.models = catalogs.get(account.id)!.map((model) => model.id)
          continue
        }
        if (service.owned()) await discover(account)
        else {
          const detail = await store.modelsDetail(account.id)
          const models = detail.length ? detail : FALLBACK_MODELS
          catalogs.set(account.id, models)
          account.models = models.map((model) => model.id)
        }
      }
      /* oxlint-enable no-await-in-loop */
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

    /** Checks every enabled account's live quota, in order. A stopped call keeps the readings taken so far. */
    async function refreshQuotas(signal?: AbortSignal) {
      const results = []
      /* oxlint-disable no-await-in-loop -- Account discovery, credential refresh, and quota writes run in order. */
      for (const account of accounts) {
        if (signal?.aborted) break
        const provider = await accountManager.getProvider(account.id)
        if (account.disabled || !provider.enabled) continue
        const checked = await checkAccount(account)
        results.push({ accountID: account.id, ok: checked.quota === "updated" })
      }
      /* oxlint-enable no-await-in-loop */
      return results
    }

    async function safeAccounts() {
      return Promise.all(
        accounts.map(async (account) => {
          const provider = await accountManager.getProvider(account.id)
          const providerID = slugProviderID(account.slug)
          const providerModels = account.models.filter(
            (model) => !provider.models.length || provider.models.includes(model),
          )
          return {
            id: account.id,
            slug: account.slug,
            email: account.email,
            planType: account.planType,
            disabled: account.disabled || (!provider.enabled ? "Provider disabled in CPA settings" : undefined),
            models: account.models,
            providerModels,
            expiresAt: account.expiresAt,
            contextLimit,
            mediaModels: providerModels.flatMap((model) => {
              const inputs = modelMedia.get(`${providerID}/${model}`)
              return inputs ? [{ model, inputs }] : []
            }),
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
        execute: async (raw, context) => {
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
                refreshQuotas: () => refreshQuotas(context.signal),
              }),
            ),
          }
        },
      })
      editor.add({
        name: "usage_overview",
        description:
          "Summarize recorded requests, tokens, failures, and estimated costs by model and day. Defaults to the last 7 days.",
        input: { type: "object", additionalProperties: false, properties: { days: DAYS_INPUT } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const days = readDays((raw as { days?: unknown } | undefined)?.days)
          return { content: JSON.stringify(await store.overview(daysAgo(days), Date.now())) }
        },
      })
      editor.add({
        name: "usage_by_account",
        description:
          "Compare recorded requests, tokens, failures, and estimated costs across accounts. Defaults to the last 7 days.",
        input: { type: "object", additionalProperties: false, properties: { days: DAYS_INPUT } },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const days = readDays((raw as { days?: unknown } | undefined)?.days)
          return { content: JSON.stringify(await store.byAccount(daysAgo(days), Date.now())) }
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
          return { content: JSON.stringify(await store.latestQuota(input?.accountID)) }
        },
      })
      editor.add({
        name: "request_events",
        description:
          "Inspect proxied requests from the last 7 days, newest first: model, tokens, latency and status. `failed` appears only on failed requests. Supports account, model and failure filters; returns 20 events by default.",
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            limit: EVENT_LIMIT_INPUT,
            accountID: { type: "string" },
            model: { type: "string" },
            failed: { type: "boolean" },
          },
        },
        options: { namespace: "cpa" },
        execute: async (raw: unknown) => {
          const input = (raw ?? {}) as EventsInput
          const { events } = await store.latestEvents({
            from: daysAgo(7),
            to: Date.now(),
            accountID: input.accountID,
            model: input.model,
            failed: input.failed,
            limit: readEventLimit(input.limit),
          })
          return { content: JSON.stringify(events.map(agentEvent)) }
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
            (await safeAccounts()).map((account) => Object.assign({}, account, { models: account.providerModels })),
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
        execute: async (raw, context) => {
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
      editor.add({
        name: "video_view",
        description: VIDEO_VIEW_DESCRIPTION,
        input: VIDEO_VIEW_INPUT,
        // A direct tool, so frames and audio reach the model as media rather than Code Mode output.
        options: { namespace: "cpa", codemode: false },
        execute: async (raw, context) => {
          const input = readVideoViewInput(raw)
          const { account, directory } = await videoAccount(context.sessionID)
          const path = isAbsolute(input.path) ? input.path : resolve(directory, input.path)
          const read = async (forceRefresh: boolean) =>
            videoReader.view(
              { token: await refreshAccount(account, forceRefresh), accountID: account.accountID },
              path,
              input,
              {
                signal: context.signal,
                beforeUpload: () =>
                  ctx.permission.assert({
                    sessionID: context.sessionID,
                    agent: context.agent,
                    source: { type: "tool", messageID: context.messageID, id: context.id },
                    action: "cpa.video.upload",
                    resources: [path],
                    save: ["*"],
                  }),
              },
            )
          try {
            return { content: await read(false) }
          } catch (error) {
            if (!(error instanceof VideoAuthError)) throw error
            pluginLog.info(`Video read for ${account.email}: sign-in rejected, refreshing once`)
            return { content: await read(true) }
          }
        },
      })
    })

    await ctx.command.transform((editor) => {
      editor.add({
        name: "cpa-report",
        description: "Summarize account usage over the last 7 days and the latest quota snapshots",
        execute: async ({ sessionID, prompt, delivery }) => {
          const checks = await refreshQuotas()
          const text = formatAgentReport({
            accounts: await safeAccounts(),
            snapshots: await store.latestQuota(),
            total: (await store.overviewForDays(7)).total,
            byAccount: await store.byAccount(daysAgo(7), Date.now()),
            preferences: await preferences.get(),
            refreshed: checks.some((check) => check.ok),
            request: prompt.text,
            now: Date.now(),
          })
          // Attachments only travel with a user prompt. Without them, a synthetic message keeps the transcript short.
          if (prompt.files?.length || prompt.agents?.length || prompt.skills?.length)
            await ctx.session.prompt({ ...prompt, sessionID, text, delivery })
          else await ctx.session.synthetic({ sessionID, text, description: "CPA report", delivery })
        },
      })
    })

    type CpaHandlers = Parameters<typeof ctx.rpc.register<typeof Cpa>>[1]
    const rpcHandlers: CpaHandlers = {
      restartServer: async () => {
        if (signInFlight) throw new Error("A Codex sign-in is in progress.")
        pluginLog.info("CPA server restart requested")
        try {
          await service.restart()
          pluginLog.info("CPA server restarted")
          await emitAccount("", "restarted")
          return { restarted: true as const }
        } catch (error) {
          pluginLog.error("CPA server restart failed")
          throw error
        }
      },
      getManagement: () => accountManager.getProviders(),
      updateProvider: async (input) => {
        const next = await accountManager.updateProvider(input)
        await reloadProviders()
        await emitAccount(next.accountID, "provider")
        return next
      },
      importAccount: async (input) => {
        await applyAccounts(await accountManager.importAccount(input))
        return { imported: true as const }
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
            return { signedIn: true as const, created: saved.created }
          } catch (err) {
            const message = err instanceof Error ? err.message : "Codex sign-in failed"
            pluginLog.error(`Codex sign-in failed: ${message}`)
            throw err
          }
        })()
        signInFlight = run
        try {
          return await run
        } finally {
          if (signInFlight === run) signInFlight = undefined
        }
      },
      removeAccount: async (input) => {
        await applyAccounts(await accountManager.removeAccount(input))
        return { removed: true as const }
      },
      checkAccount: async ({ accountID, forceRefresh }) => {
        const account = accounts.find((row) => row.id === accountID)
        if (!account) throw new Error("Account not found")
        return checkAccount(account, forceRefresh)
      },
      overview: async ({ from, to, range }) => {
        if (range) return store.overviewForDays(range === "today" ? 1 : range === "7d" ? 7 : 30)
        return store.overview(parseTime(from, daysAgo(7)), parseTime(to, Date.now()))
      },
      accounts: async () => ({ accounts: await safeAccounts() }),
      quota: async ({ accountID }, context) => {
        if (accountID && !accounts.some((account) => account.id === accountID))
          return context.error("not_found", "account not found", { accountID })
        return { snapshots: await store.latestQuota(accountID) }
      },
      requestEvents: (input) =>
        store.latestEvents({ from: daysAgo(7), to: Date.now(), ...input, limit: input.limit ?? 50 }),
      logs: async () => ({ lines: pluginLog.recent() }),
      refreshAccount: async ({ accountID }, context) => {
        const account = accounts.find((row) => row.id === accountID)
        if (!account) return context.error("not_found", "account not found", { accountID })
        const checked = await checkAccount(account)
        if (checked.credentials === "error" || checked.quota === "error")
          throw new Error(checked.message ?? "Account check failed")
        await discover(account)
        await reloadProviders()
        await emitAccount(account.id, "refreshed")
        return { accountID: account.id, email: account.email, models: account.models }
      },
      quotaHistory: async ({ accountID, model, limit }) => ({
        snapshots: await store.quotaHistory(accountID, model, limit ?? 100),
      }),
      setPrice: async ({ model, inputPer1M, outputPer1M, cacheReadPer1M }) => {
        const prev = (await store.getPrice(model)) ?? { inputPer1M: 0, outputPer1M: 0, cacheReadPer1M: 0 }
        const next = {
          inputPer1M: inputPer1M ?? prev.inputPer1M,
          outputPer1M: outputPer1M ?? prev.outputPer1M,
          cacheReadPer1M: cacheReadPer1M ?? prev.cacheReadPer1M,
        }
        await store.setPrice(model, next)
        return { model, ...next }
      },
      getPreferences: () => preferences.get(),
      updatePreferences: async (input) => {
        const next = await preferences.update(input)
        await emitEvent("preferences.updated", {})
        return next
      },
      setQuotaDisplay: async ({ quotaDisplay }) => {
        const next = await preferences.setQuotaDisplay(quotaDisplay)
        await emitEvent("preferences.updated", {})
        return next
      },
    }
    const registration = await ctx.rpc.register(Cpa, sanitizeRpc(rpcHandlers))
    registeredEvents = registration.events

    function startBackground() {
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
      const pending = new Set<Promise<unknown>>()
      function runBackground(action: () => Promise<void>) {
        if (disposed) return
        const task = action().catch(() => undefined)
        pending.add(task)
        void task.finally(() => pending.delete(task))
      }
      timers.push(
        setInterval(() => {
          if (disposed) return
          if (!service.owned()) {
            try {
              const recovery = service.recover()
              if (recovery) {
                void recovery.catch(() => pluginLog.error("CPA proxy recovery failed"))
                return
              }
            } catch {
              pluginLog.error("Could not claim the CPA listener")
            }
          }
          runBackground(syncAccounts)
        }, 10_000),
      )
      if (!service.owned()) {
        // Adopter: the owner instance discovers catalogs into KV; mirror them here.
        const mirrorCatalogs = oneAtATime(async () => {
          if (disposed) return
          try {
            let changed = false
            /* oxlint-disable no-await-in-loop -- Account discovery, credential refresh, and quota writes run in order. */
            for (const account of accounts) {
              if (disposed) return
              const detail = await store.modelsDetail(account.id)
              if (detail.length > 0 && JSON.stringify(detail) !== JSON.stringify(catalogs.get(account.id))) {
                catalogs.set(account.id, detail)
                account.models = detail.map((m) => m.id)
                changed = true
              }
            }
            /* oxlint-enable no-await-in-loop */
            if (changed && !disposed) await reloadProviders()
          } catch {
            /* Retry catalog mirroring next tick. */
          }
        })
        timers.push(setInterval(() => runBackground(mirrorCatalogs), 60_000))
      }
      if (service.owned()) {
        const pollQuota = oneAtATime(async () => {
          /* oxlint-disable no-await-in-loop -- Account discovery, credential refresh, and quota writes run in order. */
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
          /* oxlint-enable no-await-in-loop */
        })
        const rediscover = oneAtATime(async () => {
          try {
            /* oxlint-disable no-await-in-loop -- Account discovery, credential refresh, and quota writes run in order. */
            for (const account of accounts) {
              if (disposed) return
              await discover(account)
            }
            /* oxlint-enable no-await-in-loop */
            if (!disposed) await reloadProviders()
          } catch {
            /* Retry discovery next tick. */
          }
        })
        const prune = oneAtATime(async () => {
          const now = Date.now()
          const events = await store.pruneEvents(now - EVENT_RETENTION_MS)
          const history = await store.pruneQuotaHistory(now - QUOTA_HISTORY_MS)
          if (events || history)
            pluginLog.info(`Removed ${events} old request events and ${history} old quota readings`)
        })
        runBackground(pollQuota)
        runBackground(prune)
        timers.push(setInterval(() => runBackground(pollQuota), 60_000))
        timers.push(setInterval(() => runBackground(rediscover), 15 * 60_000))
        timers.push(setInterval(() => runBackground(prune), PRUNE_EVERY_MS))
        try {
          watcher = watch(accountsDir, () => {
            clearTimeout(watchTimer)
            watchTimer = setTimeout(() => runBackground(syncAccounts), 300)
          })
          watcher.on("error", () => {
            watcher?.close()
            watcher = undefined
          })
        } catch {
          // An account can be imported without an existing source folder. Polling finds later additions.
        }
      }

      return async () => {
        disposed = true
        clearTimeout(watchTimer)
        for (const timer of timers) clearInterval(timer)
        watcher?.close()
        await Promise.allSettled(pending)
      }
    }
    service.startBackground()
    publishQuota()

    pluginLog.info(
      `CPA loaded (${accounts.length} accounts, proxy ${service.owned() ? "owned" : "adopted"} on :${port})`,
    )
    console.log(
      `[cpa] loaded (${accounts.length} accounts, proxy ${service.owned() ? "owned" : "adopted"} on :${port})`,
    )
    return async () => {
      await service.stop()
      await quotaPublish
      setWhamStatusNote(undefined)
      stopLogEmit()
      console.log("[cpa] unloaded")
    }
  },
})
