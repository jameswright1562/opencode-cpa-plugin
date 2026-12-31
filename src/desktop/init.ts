import { accountDisplayName } from "../accountPreferences"
import { DEFAULT_PREFERENCES } from "../defaultPreferences"
import { jsonObject } from "../json"
import { healthCheckMessage } from "../managementData"
import type { ProviderSettings } from "../managementTypes"
import { LOG_CAP, type PluginLogLine } from "../pluginLog"
import type { CpaPreferences, PreferencesPatch } from "../preferences"
import { quotasByAccount } from "../quota"
import type { CpaRpcInput, CpaRpcMethod, CpaRpcOutput } from "../rpc"
import { createDesktopViews, type DesktopActions, type DesktopData } from "./views"

declare const module: { exports: unknown }
const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

/** Extra seconds past the host's own RPC deadline before the panel gives up on a call that never settled. */
const RPC_GRACE_SECONDS = 10
/** A server event storm must not keep one refresh looping: at most this many passes per reload. */
const MAX_RELOAD_PASSES = 2
/** Server events arrive on every proxied request; coalesce them so a refresh runs at most this often. */
const EVENT_REFRESH_DELAY_MS = 1500

/** Rejects when `promise` has not settled in `ms`, so a call the host never answers cannot wedge the panel. */
function withDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

const sameModels = (left: string[], right: string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index])

module.exports = plugin.defineWindow((ctx: WindowContext) => {
  const { Server, Layout, Dialog, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const views = createDesktopViews(ui)
  const editors = {
    path: ctx.CreateEditor(),
    displayName: ctx.CreateEditor(),
    providerName: ctx.CreateEditor(),
    warning: ctx.CreateEditor(String(DEFAULT_PREFERENCES.warningPercent)),
    critical: ctx.CreateEditor(String(DEFAULT_PREFERENCES.criticalPercent)),
  }
  const data: DesktopData = {
    preferences: DEFAULT_PREFERENCES,
    preferencesReady: false,
    quotas: {},
    errors: [],
    loading: true,
    busy: false,
    expandedModels: new Map(),
    now: Date.now(),
  }
  const redraw = () => {
    data.now = Date.now()
    changed.Fire()
  }
  for (const editor of Object.values(editors)) editor.Changed.Connect(redraw)

  async function rpc<M extends CpaRpcMethod>(method: M, input: CpaRpcInput<M>, timeout = 30): Promise<CpaRpcOutput<M>> {
    const response = await withDeadline(
      Server.RpcAsync("cpa", method, input, { server: "local", timeout }),
      (timeout + RPC_GRACE_SECONDS) * 1000,
      `CPA ${method} did not answer in time.`,
    )
    const body = jsonObject(response.json)
    if (!response.ok) {
      const message = body?.message ?? jsonObject(body?.error)?.message
      throw new Error(typeof message === "string" ? message : (response.error ?? `HTTP ${response.status}`))
    }
    // OpenCode validates the result against the method schema before sending it.
    const output = jsonObject(body && "output" in body ? body.output : body)
    if (!output) throw new Error("OpenCode returned no CPA data.")
    return output as CpaRpcOutput<M>
  }

  let selected = ""
  let selectedModels: string[] = []
  let savedModels: string[] = []
  function selectAccount(accountID: string) {
    selected = accountID
    const provider = data.providers?.find((entry) => entry.accountID === selected)
    savedModels = provider?.models ?? []
    selectedModels = savedModels
    editors.providerName.SetText(provider?.name ?? "")
    editors.displayName.SetText(data.preferences.accounts[selected]?.displayName ?? "")
    redraw()
  }

  function syncEditors(previousPreferences: CpaPreferences, previousProvider: ProviderSettings | undefined) {
    const nextPreferences = data.preferences
    if (
      previousPreferences.warningPercent !== nextPreferences.warningPercent &&
      editors.warning.Text() === String(previousPreferences.warningPercent)
    )
      editors.warning.SetText(String(nextPreferences.warningPercent))
    if (
      previousPreferences.criticalPercent !== nextPreferences.criticalPercent &&
      editors.critical.Text() === String(previousPreferences.criticalPercent)
    )
      editors.critical.SetText(String(nextPreferences.criticalPercent))
    if (data.accounts && !data.accounts.some((account) => account.id === selected)) {
      selectAccount(data.accounts[0]?.id ?? "")
      return
    }
    const provider = data.providers?.find((entry) => entry.accountID === selected)
    if (editors.providerName.Text() === (previousProvider?.name ?? "") && previousProvider?.name !== provider?.name)
      editors.providerName.SetText(provider?.name ?? "")
    if (sameModels(selectedModels, savedModels)) selectedModels = provider?.models ?? []
    savedModels = provider?.models ?? []
    const oldName = previousPreferences.accounts[selected]?.displayName ?? ""
    const nextName = nextPreferences.accounts[selected]?.displayName ?? ""
    if (oldName !== nextName && editors.displayName.Text() === oldName) editors.displayName.SetText(nextName)
  }

  let nextPoll = 0
  let loading: Promise<void> | undefined
  let loadAgain = false
  let queuedRefresh: ReturnType<typeof setTimeout> | undefined

  async function load() {
    const previous = data.preferences
    const previousProvider = data.providers?.find((entry) => entry.accountID === selected)
    const preferenceRequest = rpc("getPreferences", {})
    const [preferences, accounts, quota, usage, management] = await Promise.allSettled([
      preferenceRequest,
      rpc("accounts", {}),
      rpc("quota", {}),
      preferenceRequest.catch(() => previous).then(({ range }) => rpc("overview", { range })),
      rpc("getManagement", {}),
    ])
    const problems: string[] = []
    if (preferences.status === "fulfilled") {
      if (previous.modelList !== preferences.value.modelList) data.expandedModels.clear()
      data.preferences = preferences.value
      data.preferencesReady = true
    } else problems.push("Could not load display preferences.")
    if (accounts.status === "fulfilled") {
      data.accounts = accounts.value.accounts
      for (const accountID of data.expandedModels.keys())
        if (!data.accounts.some((account) => account.id === accountID)) data.expandedModels.delete(accountID)
    } else problems.push("Could not load accounts. Check that CPA is running on OpenCode’s local server.")
    if (quota.status === "fulfilled") data.quotas = quotasByAccount(quota.value.snapshots)
    else problems.push("Could not update quotas.")
    if (usage.status === "fulfilled") {
      data.total = usage.value.total
      data.byModel = usage.value.byModel
    } else {
      if (previous.range !== data.preferences.range) {
        data.total = undefined
        data.byModel = undefined
      }
      problems.push("Could not update usage totals.")
    }
    if (management.status === "fulfilled") data.providers = management.value.providers
    else problems.push("Could not update provider settings.")
    data.errors = problems
    syncEditors(previous, previousProvider)
  }

  function reload(invalidate = false): Promise<void> {
    if (loading) {
      if (invalidate) loadAgain = true
      return loading
    }
    data.loading = true
    redraw()
    loading = (async () => {
      try {
        let passes = 0
        do {
          loadAgain = false
          passes += 1
          // An event received during a read needs a subsequent snapshot, but only a bounded number of them
          // here: events keep arriving while requests run, and an unbounded loop leaves the panel busy forever.
          // oxlint-disable-next-line no-await-in-loop
          await load()
          redraw()
        } while (loadAgain && passes < MAX_RELOAD_PASSES)
      } catch {
        data.errors = ["Could not read CPA data from the local server."]
      } finally {
        data.loading = false
        nextPoll = Date.now() + data.preferences.refreshIntervalSeconds * 1000
        loading = undefined
        redraw()
        // Events that landed after the last pass still get a fresh read, on the coalescing timer.
        if (loadAgain) queueRefresh()
      }
    })()
    return loading
  }

  function queueRefresh() {
    if (queuedRefresh !== undefined) return
    queuedRefresh = setTimeout(() => {
      queuedRefresh = undefined
      void reload(true)
    }, EVENT_REFRESH_DELAY_MS)
  }

  let lines: PluginLogLine[] | undefined
  let logError = ""
  let logRequest = 0
  let queuedLogRefresh: ReturnType<typeof setTimeout> | undefined
  const openLogSessions = new Set<string>()

  async function loadLogs() {
    const request = ++logRequest
    try {
      const response = await rpc("logs", {})
      if (request !== logRequest) return
      lines = response.lines.slice(-LOG_CAP)
      logError = ""
    } catch {
      if (request === logRequest) logError = "Could not load CPA logs. Select Reload to try again."
    } finally {
      if (request === logRequest) redraw()
    }
  }

  function refreshLogs() {
    if (queuedLogRefresh !== undefined || !openLogSessions.size) return
    queuedLogRefresh = setTimeout(() => {
      queuedLogRefresh = undefined
      if (openLogSessions.size) void loadLogs()
    }, 250)
  }

  async function run(action: () => Promise<unknown>, message: string) {
    if (data.busy) return false
    data.busy = true
    data.feedback = undefined
    redraw()
    try {
      await action()
      if (!data.feedback) data.feedback = { message }
      await reload(true)
      return true
    } catch (error) {
      const detail = error instanceof Error ? error.message : ""
      data.feedback = {
        error: true,
        message: /^(A Codex|Codex sign-in|ChatGPT|Sign-in|Account names|Thresholds)/.test(detail)
          ? detail
          : "The action could not be completed. Check the account or the local OpenCode server and try again.",
      }
      return false
    } finally {
      data.busy = false
      redraw()
    }
  }

  function updatePreferences(patch: PreferencesPatch) {
    return run(() => rpc("updatePreferences", patch), "Preferences saved.")
  }

  const openSettings = () => Layout.OpenSettings("cpa")
  const actions: DesktopActions = {
    restartServer: () => run(() => rpc("restartServer", {}, 225), "CPA server restarted."),
    reload: () => reload(),
    openSettings,
    refreshAccount: (accountID) => run(() => rpc("refreshAccount", { accountID }), "Account refreshed."),
    toggleModels: (accountID, expanded) => {
      data.expandedModels.set(accountID, expanded)
      redraw()
    },
    updatePreferences,
    resetPreferences: async () => {
      const { accounts: _accounts, ...defaults } = DEFAULT_PREFERENCES
      if (await updatePreferences(defaults)) {
        editors.warning.SetText(String(data.preferences.warningPercent))
        editors.critical.SetText(String(data.preferences.criticalPercent))
      }
    },
    saveThresholds: () =>
      updatePreferences({
        warningPercent: Number(editors.warning.Text()),
        criticalPercent: Number(editors.critical.Text()),
      }),
    signIn: () => run(() => rpc("signInChatGpt", {}, 225), "Codex account connected."),
    importAccount: async () => {
      const filePath = editors.path.Text().trim()
      if (filePath && (await run(() => rpc("importAccount", { filePath }), "Account imported.")))
        editors.path.SetText("")
    },
    selectAccount,
    saveDisplayName: (accountID) =>
      updatePreferences({
        accounts: { [accountID]: { displayName: editors.displayName.Text().trim() } },
      }),
    enableProvider: (accountID, enabled) =>
      run(() => rpc("updateProvider", { accountID, enabled }), "Provider updated."),
    selectModels: (models) => {
      selectedModels = models
      redraw()
    },
    saveProvider: async (accountID) => {
      const saved = await run(
        () =>
          rpc("updateProvider", {
            accountID,
            name: editors.providerName.Text().trim(),
            models: selectedModels,
          }),
        "Provider saved.",
      )
      const provider = data.providers?.find((entry) => entry.accountID === accountID)
      if (saved && provider && selected === accountID) {
        editors.providerName.SetText(provider.name)
        selectedModels = provider.models
        redraw()
      }
    },
    checkAccount: (accountID, forceRefresh) =>
      run(async () => {
        const result = await rpc("checkAccount", { accountID, forceRefresh })
        data.feedback = {
          message: healthCheckMessage(result),
          error: result.credentials === "error" || result.quota === "error",
        }
      }, "Account check completed."),
    removeAccount: async (account) => {
      if (data.busy) return
      if (
        !(await Dialog.ConfirmAsync({
          title: `Remove ${accountDisplayName(account, data.preferences)}?`,
          body: "This disconnects the account and removes its provider from OpenCode.",
          confirmLabel: "Remove account",
          destructive: true,
        }))
      )
        return
      await run(() => rpc("removeAccount", { accountID: account.id }), "Account removed.")
    },
  }

  ctx.AddCommand({
    id: "open-dashboard",
    title: "Open CPA dashboard",
    group: "CPA",
    bind: "mod+alt+c",
    requiresSession: true,
    slash: { name: "cpa" },
    run: () => Layout.TogglePanel("main"),
  })
  ctx.AddCommand({
    id: "open-logs",
    title: "Open CPA logs",
    group: "CPA",
    requiresSession: true,
    slash: { name: "cpa-logs" },
    run: () => Layout.OpenPanel("logs"),
  })
  ctx.AddPanel({
    id: "main",
    title: "CPA Usage",
    width: 420,
    order: 40,
    mobile: { kind: "menu", title: "CPA Usage", order: 45 },
    render: (view) => view.Memo("dashboard", changed.Version(), () => views.dashboard(view, data, actions)),
  })
  ctx.AddPanel({
    id: "logs",
    title: "CPA Logs",
    width: 420,
    order: 41,
    mobile: { kind: "menu", title: "CPA Logs", order: 46 },
    onFocus: ({ sessionId }) => {
      openLogSessions.add(sessionId)
      void loadLogs()
    },
    onClose: ({ sessionId }) => {
      openLogSessions.delete(sessionId)
    },
    render: (view) => view.Memo("logs", changed.Version(), () => views.logs(view, lines, logError, loadLogs)),
  })
  ctx.AddSettingsPage({
    id: "cpa",
    title: "CPA accounts",
    icon: "settings-gear",
    render: (view) =>
      view.Memo("settings", changed.Version(), () =>
        views.settings(view, data, actions, editors, selected, selectedModels),
      ),
  })
  ctx.AddTitlebarItem({
    id: "status",
    show: () => ({ label: "", title: "CPA accounts", icon: "settings-gear" }),
    run: openSettings,
  })
  // The pill belongs to a session whose model runs through a CPA account (`cpa-<slug>`), so it stays
  // off every other session's composer. Clicking it opens that session's CPA usage panel.
  const usesCpa = (sessionId: string) => Sessions.Get(sessionId)?.providerId?.startsWith("cpa-") === true
  const pill = ctx.AddComposerPill({
    id: "accounts",
    show: (props) => {
      changed.Version()
      if (!usesCpa(props.sessionId)) return null
      const count = data.accounts?.filter((account) => !account.disabled).length
      return count === undefined
        ? undefined
        : {
            label: `${count} CPA ${count === 1 ? "account" : "accounts"}`,
            title: "Open CPA usage",
            tone: count === 0 ? "danger" : undefined,
          }
    },
    run: (props) => Layout.OpenPanel("main", { sessionId: props.sessionId }),
  })
  // `show` is only re-called on request, so a model switch has to ask for it.
  const seenProvider = new Map<string, string | undefined>()
  Sessions.Changed.Connect((session) => {
    if (seenProvider.has(session.id) && seenProvider.get(session.id) === session.providerId) return
    seenProvider.set(session.id, session.providerId)
    pill.Refresh()
  })

  for (const name of ["account.updated", "usage.updated", "preferences.updated"])
    Server.OnEvent(`rpc.cpa.${name}`, { server: "local" }).Connect(queueRefresh)
  Server.OnEvent("rpc.cpa.log.added", { server: "local" }).Connect(refreshLogs)
  Server.Connected.Connect((connected) => {
    if (connected) {
      queueRefresh()
      refreshLogs()
    }
  })
  setInterval(() => {
    if (data.preferences.refreshIntervalSeconds > 0 && Date.now() >= nextPoll) void reload()
    else redraw()
  }, 30_000)
  task.spawn(() => reload())
})
