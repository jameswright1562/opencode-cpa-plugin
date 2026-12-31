import type { CpaAccount, ModelUsage, QuotaSnapshot, QuotaWindow, UsageTotals } from "../cpaData"
import type { CpaPreferences, PreferencesPatch } from "../preferences"
import { accountDisplayName, usagePeriodLabel, visibleAccounts } from "../accountPreferences"
import { formatAge, formatReset, quotaLabel, quotaPercent, resetExpiryLines, resetsLabel } from "../quota"

import type { PluginLogLine } from "../pluginLog"
import type { ProviderSettings } from "../managementTypes"
import { displayedQuotaPercent } from "../quotaDisplay"

export type DesktopData = {
  preferences: CpaPreferences
  preferencesReady: boolean
  accounts?: CpaAccount[]
  quotas: Record<string, QuotaSnapshot>
  total?: UsageTotals
  byModel?: ModelUsage[]
  providers?: ProviderSettings[]
  errors: string[]
  loading: boolean
  busy: boolean
  feedback?: { message: string; error?: boolean }
  expandedModels: Map<string, boolean>
  now: number
}

export type SettingsEditors = {
  path: Editor
  displayName: Editor
  providerName: Editor
  warning: Editor
  critical: Editor
}

export type DesktopActions = {
  restartServer(): unknown
  reload(): unknown
  openSettings(): void
  refreshAccount(accountID: string): unknown
  toggleModels(accountID: string, expanded: boolean): void
  updatePreferences(patch: PreferencesPatch): unknown
  resetPreferences(): unknown
  saveThresholds(): unknown
  signIn(): unknown
  importAccount(): unknown
  selectAccount(accountID: string): void
  saveDisplayName(accountID: string): unknown
  enableProvider(accountID: string, enabled: boolean): unknown
  selectModels(models: string[]): void
  saveProvider(accountID: string): unknown
  checkAccount(accountID: string, forceRefresh: boolean): unknown
  removeAccount(account: CpaAccount): unknown
}

type HandlerView = Pick<View, "Handler">
type Children = (UiNode | string | number | null | false | undefined)[]
/** The native controls CPA renders, also implemented by the browser story adapter. */
export type DesktopUi = Pick<
  UiLibrary,
  "button" | "field" | "select" | "switch" | "checkbox" | "spacer" | "settingsRow"
> & {
  box(props: UiBoxProps, children?: Children): UiNode
  row(props: UiBoxProps, children?: Children): UiNode
  col(props: UiBoxProps, children?: Children): UiNode
  text(content: string | number, props?: UiTextProps): UiNode
}
const card = { border: "border-weak", radius: 8, pad: 12, gap: 8, w: "full" } as const
const muted = { color: "text-weak", size: 12, wrap: true } as const
const formatNumber = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
/** 1.2K, 34M, 1.1B. Written out rather than Intl so it renders the same in every desktop runtime. */
const compactNumber = (value: number) => {
  for (const [size, unit] of [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ] as const)
    if (value >= size) return `${(value / size).toFixed(value >= size * 100 ? 0 : 1).replace(/\.0$/, "")}${unit}`
  return String(Math.round(value))
}
const cachedPercent = (cached: number | undefined, input: number | undefined) =>
  input ? `${Math.round((100 * (cached ?? 0)) / input)}%` : "0%"
const joinWords = (words: readonly string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? "")

/** Context window and the models that take audio or video, e.g. "Context 500K tokens · gpt-6.3-astra takes audio and video". */
function capabilityLine(account: CpaAccount) {
  const parts = account.contextLimit ? [`Context ${compactNumber(account.contextLimit)} tokens`] : []
  for (const media of account.mediaModels ?? []) parts.push(`${media.model} takes ${joinWords(media.inputs)}`)
  return parts.join(" · ")
}

export function createDesktopViews(ui: DesktopUi) {
  const button = (view: HandlerView, text: string, run: () => unknown, disabled = false, variant?: ButtonVariant) =>
    ui.button({
      text,
      size: "small",
      variant,
      disabled,
      onPress: view.Handler(async () => {
        await run()
      }),
    })
  const heading = (text: string) => ui.text(text, { size: 15, weight: "semibold", role: "heading" })
  const error = (text: string) => ui.text(text, { ...muted, color: "status-danger", role: "alert" })
  const row = (children: Children) => ui.row({ gap: 8, align: "center", wrap: true }, children)

  function feedback(data: DesktopData) {
    return [
      ...data.errors.map(error),
      data.feedback && (data.feedback.error ? error(data.feedback.message) : ui.text(data.feedback.message, muted)),
      data.busy && ui.text("Working…", muted),
    ]
  }

  function quota(window: QuotaWindow, data: DesktopData) {
    const label = quotaLabel(window.name)
    const mode = data.preferences.quotaDisplay
    const percent = displayedQuotaPercent(window.usedPercent, mode)
    const used = quotaPercent(window.usedPercent) ?? 0
    const colour =
      used >= data.preferences.criticalPercent
        ? "status-danger"
        : used >= data.preferences.warningPercent
          ? "status-warning"
          : "status-success"
    return ui.col({ key: window.name, gap: 4, w: "full" }, [
      row([
        ui.text(label),
        ui.spacer(),
        ui.text(percent === undefined ? "Unknown" : `${Math.round(percent)}% ${mode}`, { weight: "medium" }),
      ]),
      ui.row({ w: "full", h: 5, radius: 3, fill: "surface-2", clip: true, label }, [
        percent !== undefined && ui.box({ w: `${percent}%`, h: 5, fill: colour }),
      ]),
      ui.text(formatReset(window.resetsAt, data.now), muted),
    ])
  }

  function accountCard(view: HandlerView, data: DesktopData, account: CpaAccount, actions: DesktopActions) {
    const prefs = data.preferences
    const snapshot = data.quotas[account.id]
    const windows = (snapshot?.windows ?? []).filter(
      (entry) => entry.usedPercent !== undefined || entry.resetsAt !== undefined,
    )
    const exhausted = windows.some((entry) => quotaPercent(entry.usedPercent) === 100)
    const models = account.providerModels ?? account.models
    const expanded = data.expandedModels.get(account.id) ?? prefs.modelList === "expanded"
    return ui.col({ ...card, key: account.id, pad: prefs.compact ? 8 : 12, gap: prefs.compact ? 5 : 9 }, [
      row([
        heading(accountDisplayName(account, prefs)),
        ui.spacer(),
        ui.text(account.disabled ? "Disabled" : exhausted ? "Limit reached" : "Active", {
          color: account.disabled || exhausted ? "status-warning" : "status-success",
          size: 12,
        }),
      ]),
      ui.text(
        [account.planType || "Plan unknown", !prefs.hideEmails && account.email].filter(Boolean).join(" · "),
        muted,
      ),
      !!account.disabled && ui.text(account.disabled, muted),
      !!capabilityLine(account) && ui.text(capabilityLine(account), muted),
      ...(windows.length ? windows.map((entry) => quota(entry, data)) : [ui.text("Quota data unavailable", muted)]),
      !!resetsLabel(snapshot?.availableResets) &&
        ui.text(resetsLabel(snapshot?.availableResets)!, { weight: "medium" }),
      ...resetExpiryLines(snapshot?.resetCredits, data.now).map((line) => ui.text(line, muted)),
      prefs.modelList !== "hidden" &&
        ui.col({ gap: 4 }, [
          button(
            view,
            expanded ? "Hide models" : `Show models (${models.length})`,
            () => actions.toggleModels(account.id, !expanded),
            false,
            "ghost",
          ),
          expanded && ui.text(models.join(", ") || "No models discovered.", muted),
        ]),
      row([
        ui.text(snapshot ? `Quota checked ${formatAge(snapshot.ts, data.now)}` : "No quota snapshot", muted),
        ui.spacer(),
        button(view, "Refresh account", () => actions.refreshAccount(account.id), data.busy),
      ]),
    ])
  }

  /** Requests, how much input was cached, and which models the tokens went to. */
  function usage(data: DesktopData) {
    const total = data.total
    const title = ui.text(usagePeriodLabel(data.preferences.range), { weight: "semibold" })
    if (!total) return ui.col(card, [title, ui.text("Usage totals unavailable", muted)])
    const requests = total.requests ?? 0
    const input = total.inputTokens ?? 0
    const models = (data.byModel ?? [])
      .filter((model) => model.requests > 0)
      .toSorted((a, b) => b.requests - a.requests)
    return ui.col(card, [
      title,
      row([ui.text(`${formatNumber(requests)} requests`), ui.text(`${formatNumber(total.failed ?? 0)} failed`, muted)]),
      row([
        ui.text(`${compactNumber(input)} input`),
        ui.text(`${cachedPercent(total.cachedTokens, input)} cached`),
        ui.text(`${compactNumber(total.outputTokens ?? 0)} output`),
      ]),
      requests > 0 && ui.text(`Average context ${compactNumber(input / requests)} tokens per request`, muted),
      models.length > 0 &&
        ui.col({ gap: 4, w: "full" }, [
          ui.text("By model", { weight: "medium" }),
          ...models.map((model) =>
            ui.row({ key: model.model, gap: 8, w: "full", align: "center", wrap: true }, [
              ui.text(model.model),
              ui.spacer(),
              ui.text(
                `${formatNumber(model.requests)} requests · ${compactNumber(model.inputTokens)} input · ${cachedPercent(model.cachedTokens, model.inputTokens)} cached`,
                muted,
              ),
            ]),
          ),
        ]),
    ])
  }

  function dashboard(view: HandlerView, data: DesktopData, actions: DesktopActions) {
    const accounts = visibleAccounts(data.accounts ?? [], data.preferences, data.quotas)
    return ui.col({ w: "full", h: "full", scrollY: true, focusable: true, pad: 14, gap: 12 }, [
      row([
        heading("CPA Usage"),
        ui.spacer(),
        button(view, "Settings", actions.openSettings),
        button(view, "Reload", actions.reload, data.loading),
      ]),
      ...feedback(data),
      data.loading && data.accounts === undefined && ui.text("Loading CPA data…", muted),
      usage(data),
      data.accounts !== undefined &&
        accounts.length === 0 &&
        ui.text(
          data.accounts.length
            ? "No accounts match your display preferences."
            : "No accounts connected. Open Settings to connect one.",
          muted,
        ),
      ...accounts.map((account) => accountCard(view, data, account, actions)),
    ])
  }

  function logs(view: HandlerView, lines: PluginLogLine[] | undefined, problem: string, reload: () => unknown) {
    return ui.col({ w: "full", h: "full", pad: 14, gap: 10 }, [
      row([heading("CPA Logs"), ui.spacer(), button(view, "Reload", reload)]),
      !!problem && error(problem),
      ui.col(
        {
          w: "full",
          grow: 1,
          minH: 0,
          scrollY: true,
          stickBottom: true,
          focusable: true,
          gap: 5,
          label: "CPA log entries",
        },
        lines?.length
          ? lines.map((line) =>
              ui.text(`${new Date(line.timestamp).toLocaleTimeString()}  ${line.level}  ${line.message}`, {
                size: 12,
                mono: true,
                wrap: true,
                color: line.level === "error" ? "status-danger" : "text-base",
              }),
            )
          : [ui.text(lines ? "No log lines yet." : problem ? "Logs unavailable" : "Loading logs…", muted)],
      ),
    ])
  }

  const select = (
    view: HandlerView,
    label: string,
    value: string,
    options: [string, string][],
    change: (value: string) => unknown,
    disabled = false,
  ) =>
    ui.select({
      label,
      value,
      disabled,
      options: options.map(([optionValue, optionLabel]) => ({ value: optionValue, label: optionLabel })),
      onChange: view.Handler(async (event) => {
        if (event.value !== undefined) await change(event.value)
      }),
    })

  const toggle = (
    view: HandlerView,
    title: string,
    checked: boolean,
    change: (checked: boolean) => unknown,
    disabled: boolean,
  ) =>
    ui.settingsRow(
      { id: title.toLowerCase().replaceAll(" ", "-"), title },
      ui.switch({
        label: title,
        checked,
        disabled,
        onChange: view.Handler(async (event) => {
          if (event.checked !== undefined) await change(event.checked)
        }),
      }),
    )

  const field = (editor: Editor, label: string, disabled: boolean, placeholder?: string) =>
    ui.field({ editor, label, placeholder, disabled, w: "full" })

  function settings(
    view: HandlerView,
    data: DesktopData,
    actions: DesktopActions,
    editors: SettingsEditors,
    accountID: string,
    selectedModels: string[],
  ) {
    const prefs = data.preferences
    const disabled = data.busy || !data.preferencesReady
    const accounts = visibleAccounts(data.accounts ?? [], prefs, data.quotas, true)
    const account = accounts.find((entry) => entry.id === accountID)
    const provider = data.providers?.find((entry) => entry.accountID === accountID)
    const choices: [string, string][] = accounts.map((entry) => [entry.id, accountDisplayName(entry, prefs)])
    const thresholdWarning = Number(editors.warning.Text())
    const thresholdCritical = Number(editors.critical.Text())
    const thresholdsValid = thresholdWarning > 0 && thresholdWarning < thresholdCritical && thresholdCritical <= 100
    const setting = (
      title: string,
      value: string,
      options: [string, string][],
      change: (value: string) => PreferencesPatch,
    ) =>
      ui.settingsRow(
        { id: title.toLowerCase().replaceAll(" ", "-"), title },
        select(view, title, value, options, (next) => actions.updatePreferences(change(next)), disabled),
      )
    return ui.col({ w: "full", gap: 16, pb: 16 }, [
      row([
        button(view, "Reload CPA data", actions.reload, data.loading),
        button(view, "Restart CPA server", actions.restartServer, data.busy),
      ]),
      ...feedback(data),
      ui.col(card, [
        heading("Connect an account"),
        button(view, "Continue with ChatGPT", actions.signIn, data.busy, "primary"),
        ui.text("Account file path", muted),
        field(editors.path, "Account file path", data.busy, "/absolute/path/to/auth.json"),
        button(view, "Import account", actions.importAccount, data.busy || !editors.path.Text().trim()),
      ]),
      ui.col(card, [
        heading("Display preferences"),
        setting(
          "Usage period",
          prefs.range,
          [
            ["today", "Today"],
            ["7d", "Last 7 days"],
            ["30d", "Last 30 days"],
          ],
          (range) => ({ range: range as CpaPreferences["range"] }),
        ),
        setting(
          "Quota display",
          prefs.quotaDisplay,
          [
            ["used", "Percentage used"],
            ["remaining", "Percentage remaining"],
          ],
          (quotaDisplay) => ({ quotaDisplay: quotaDisplay as CpaPreferences["quotaDisplay"] }),
        ),
        setting(
          "Model lists",
          prefs.modelList,
          [
            ["collapsed", "Collapsed"],
            ["expanded", "Expanded"],
            ["hidden", "Hidden"],
          ],
          (modelList) => ({ modelList: modelList as CpaPreferences["modelList"] }),
        ),
        setting(
          "Account order",
          prefs.accountSort,
          [
            ["original", "Original order"],
            ["name", "Display name"],
            ["quota", "Lowest quota usage"],
          ],
          (accountSort) => ({ accountSort: accountSort as CpaPreferences["accountSort"] }),
        ),
        setting(
          "Automatic refresh",
          String(prefs.refreshIntervalSeconds),
          [
            ["0", "Off"],
            ["30", "Every 30 seconds"],
            ["60", "Every minute"],
            ["300", "Every 5 minutes"],
          ],
          (seconds) => ({ refreshIntervalSeconds: Number(seconds) as CpaPreferences["refreshIntervalSeconds"] }),
        ),
        toggle(view, "Compact layout", prefs.compact, (compact) => actions.updatePreferences({ compact }), disabled),
        toggle(
          view,
          "Hide email addresses",
          prefs.hideEmails,
          (hideEmails) => actions.updatePreferences({ hideEmails }),
          disabled,
        ),
        toggle(
          view,
          "Show disabled accounts",
          prefs.showDisabledAccounts,
          (showDisabledAccounts) => actions.updatePreferences({ showDisabledAccounts }),
          disabled,
        ),
        ui.text("Warning threshold (%)", muted),
        field(editors.warning, "Warning threshold (%)", disabled),
        ui.text("Critical threshold (%)", muted),
        field(editors.critical, "Critical threshold (%)", disabled),
        !disabled && !thresholdsValid && error("Enter thresholds with 0 < warning < critical ≤ 100."),
        row([
          button(view, "Save thresholds", actions.saveThresholds, disabled || !thresholdsValid),
          button(view, "Reset display settings", actions.resetPreferences, disabled),
        ]),
      ]),
      ui.col(card, [
        heading("Manage connected accounts"),
        choices.length > 0 && select(view, "Account", accountID, choices, actions.selectAccount, data.busy),
        !choices.length && ui.text(data.accounts ? "No accounts connected." : "Accounts unavailable", muted),
        account &&
          ui.col({ gap: 8 }, [
            ui.text("Display name", muted),
            field(editors.displayName, "Display name", disabled, account.slug),
            button(view, "Save display name", () => actions.saveDisplayName(accountID), disabled),
            toggle(
              view,
              "Hide from dashboard",
              Boolean(prefs.accounts[accountID]?.hiddenFromDashboard),
              (hiddenFromDashboard) =>
                actions.updatePreferences({ accounts: { [accountID]: { hiddenFromDashboard } } }),
              disabled,
            ),
            ui.text(`Provider ID · cpa-${account.slug}`, muted),
            provider &&
              toggle(
                view,
                "Enable provider",
                provider.enabled,
                (enabled) => actions.enableProvider(accountID, enabled),
                data.busy,
              ),
            provider && ui.text("Provider name", muted),
            provider && field(editors.providerName, "Provider name", data.busy),
            provider &&
              ui.checkbox({
                text: "All discovered models, including new ones",
                checked: !selectedModels.length,
                disabled: data.busy,
                onChange: view.Handler(() => actions.selectModels([])),
              }),
            ...(provider
              ? [...new Set([...account.models, ...selectedModels])].map((model) =>
                  ui.checkbox({
                    text: model,
                    checked: selectedModels.includes(model),
                    disabled: data.busy,
                    onChange: view.Handler((event) =>
                      actions.selectModels(
                        event.checked ? [...selectedModels, model] : selectedModels.filter((item) => item !== model),
                      ),
                    ),
                  }),
                )
              : []),
            provider && button(view, "Save provider", () => actions.saveProvider(accountID), data.busy),
            ui.text(
              `Sign-in expiry · ${account.expiresAt ? new Date(account.expiresAt).toLocaleString() : "Unavailable"}`,
              muted,
            ),
            row([
              button(view, "Check credentials and quota", () => actions.checkAccount(accountID, false), data.busy),
              button(view, "Refresh sign-in tokens", () => actions.checkAccount(accountID, true), data.busy),
              button(view, "Remove account", () => actions.removeAccount(account), data.busy, "danger"),
            ]),
          ]),
      ]),
    ])
  }

  return { dashboard, logs, settings }
}
