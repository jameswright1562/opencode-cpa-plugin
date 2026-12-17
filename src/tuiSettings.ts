import type { Plugin } from "@opencode/plugin/tui"
import type { CpaAccount } from "./cpaData"
import { DEFAULT_PREFERENCES, parsePreferences, type CpaPreferences, type PreferencesSource } from "./preferences"
import { accountDisplayName, usagePeriodLabel } from "./accountPreferences"
import type { ManagementSource } from "./managementData"
import { openTuiManagement } from "./tuiManagement"

type Setting =
  | "range"
  | "quotaDisplay"
  | "modelList"
  | "accountSort"
  | "refreshIntervalSeconds"
  | "compact"
  | "hideEmails"
  | "showDisabledAccounts"
  | "thresholds"
  | "accounts"
  | "reset"
  | "management"
  | "logs"

export async function openTuiSettings(
  context: Pick<Plugin.Context, "ui">,
  source: PreferencesSource,
  loadAccounts: () => Promise<CpaAccount[]>,
  management?: ManagementSource,
  loadLogs?: () => Promise<readonly { timestamp: number; level: string; message: string }[]>,
): Promise<void> {
  const ui = context.ui
  try {
    const current = parsePreferences(await source.get())
    const setting = await ui.dialog.select<Setting>({
      title: "CPA settings",
      options: [
        ...(management
          ? [
              {
                title: "Providers, accounts, and live checks",
                value: "management" as const,
                description: "Import, remove, configure, or check an account",
              },
            ]
          : []),
        { title: "Usage period", value: "range", description: usagePeriodLabel(current.range) },
        {
          title: "Quota display",
          value: "quotaDisplay",
          description: current.quotaDisplay === "used" ? "Percentage used" : "Percentage remaining",
        },
        {
          title: "Model lists",
          value: "modelList",
          description: { expanded: "Model names", collapsed: "Model count", hidden: "Hidden" }[current.modelList],
        },
        {
          title: "Account order",
          value: "accountSort",
          description: { original: "Original order", name: "Display name", quota: "Lowest quota usage" }[
            current.accountSort
          ],
        },
        {
          title: "Automatic refresh",
          value: "refreshIntervalSeconds",
          description: current.refreshIntervalSeconds
            ? `${current.refreshIntervalSeconds} seconds`
            : "Off (live events remain enabled)",
        },
        { title: "Compact layout", value: "compact", description: current.compact ? "On" : "Off" },
        { title: "Hide email addresses", value: "hideEmails", description: current.hideEmails ? "On" : "Off" },
        {
          title: "Show disabled accounts",
          value: "showDisabledAccounts",
          description: current.showDisabledAccounts ? "On" : "Off",
        },
        {
          title: "Quota warning thresholds",
          value: "thresholds",
          description: `${current.warningPercent}% / ${current.criticalPercent}% used`,
        },
        { title: "Account names and visibility", value: "accounts" },
        { title: "Reset display settings", value: "reset", description: "Preserves account names and visibility" },
        ...(loadLogs
          ? [{ title: "Show recent logs", value: "logs" as const, description: "Plain text from this session" }]
          : []),
      ],
    })
    if (!setting) return
    if (setting === "management" && management) {
      await openTuiManagement(context, management, loadAccounts)
      return
    }
    if (setting === "logs") {
      try {
        const lines = (await loadLogs?.()) ?? []
        const message =
          lines.length === 0
            ? "No log lines yet."
            : lines.map((line) => `${new Date(line.timestamp).toISOString()} ${line.level} ${line.message}`).join("\n")
        await ui.dialog.alert({ title: "CPA logs", message })
      } catch {
        await ui.dialog.alert({ title: "CPA logs", message: "Could not load logs." })
      }
      return
    }
    async function choose<T>(dialogTitle: string, selected: T, choices: readonly (readonly [T, string])[]) {
      return ui.dialog.select<T>({
        title: dialogTitle,
        current: selected,
        options: choices.map(([value, title]) => ({ value, title })),
      })
    }
    async function save<K extends keyof CpaPreferences>(key: K, value: CpaPreferences[K] | undefined) {
      if (value !== undefined) await source.update({ [key]: value })
    }
    if (setting === "range")
      await save(
        setting,
        await choose("Usage period", current.range, [
          ["today", "Today"],
          ["7d", "Last 7 days"],
          ["30d", "Last 30 days"],
        ]),
      )
    if (setting === "quotaDisplay")
      await save(
        setting,
        await choose("Quota display", current.quotaDisplay, [
          ["used", "Percentage used"],
          ["remaining", "Percentage remaining"],
        ]),
      )
    if (setting === "modelList")
      await save(
        setting,
        await choose("Model lists", current.modelList, [
          ["collapsed", "Collapsed"],
          ["expanded", "Expanded"],
          ["hidden", "Hidden"],
        ]),
      )
    if (setting === "accountSort")
      await save(
        setting,
        await choose("Account order", current.accountSort, [
          ["original", "Original order"],
          ["name", "Display name"],
          ["quota", "Lowest quota usage"],
        ]),
      )
    if (setting === "refreshIntervalSeconds")
      await save(
        setting,
        await choose("Automatic refresh", current.refreshIntervalSeconds, [
          [0, "Off"],
          [30, "Every 30 seconds"],
          [60, "Every minute"],
          [300, "Every 5 minutes"],
        ]),
      )
    if (setting === "compact" || setting === "hideEmails" || setting === "showDisabledAccounts")
      await save(
        setting,
        await choose(
          setting === "compact"
            ? "Compact layout"
            : setting === "hideEmails"
              ? "Hide email addresses"
              : "Show disabled accounts",
          current[setting],
          [
            [true, "On"],
            [false, "Off"],
          ],
        ),
      )
    if (setting === "thresholds") {
      const warning = await ui.dialog.prompt({
        title: "Warning threshold (% used)",
        value: String(current.warningPercent),
      })
      if (warning === undefined) return
      const critical = await ui.dialog.prompt({
        title: "Critical threshold (% used)",
        value: String(current.criticalPercent),
      })
      if (critical === undefined) return
      if (!(Number(warning) > 0 && Number(warning) < Number(critical) && Number(critical) <= 100)) {
        ui.toast.show({ title: "Invalid thresholds", message: "Enter 0 < warning < critical ≤ 100." })
        return
      }
      await source.update({ warningPercent: Number(warning), criticalPercent: Number(critical) })
    }
    if (setting === "accounts") {
      const accounts = await loadAccounts()
      if (!accounts.length) {
        ui.toast.show({ message: "No accounts connected." })
        return
      }
      const id = await ui.dialog.select({
        title: "Account preferences",
        options: accounts.map((account) => ({
          value: account.id,
          title: accountDisplayName(account, current),
          description: current.hideEmails ? account.planType : account.email,
        })),
      })
      if (!id) return
      const account = accounts.find((candidate) => candidate.id === id)!
      const action = await ui.dialog.select({
        title: accountDisplayName(account, current),
        options: [
          { value: "name", title: "Change display name" },
          {
            value: "visibility",
            title: current.accounts[id]?.hiddenFromDashboard ? "Show on dashboards" : "Hide from dashboards",
            description: "Does not disable requests",
          },
        ],
      })
      if (action === "name") {
        const name = await ui.dialog.prompt({
          title: "Display name",
          description: "Leave blank to use the original account name.",
          value: current.accounts[id]?.displayName ?? "",
        })
        if (name === undefined) return
        if (name.trim().length > 80) {
          ui.toast.show({ message: "Account names must be at most 80 characters." })
          return
        }
        await source.update({ accounts: { [id]: { displayName: name.trim() } } })
      }
      if (action === "visibility")
        await source.update({ accounts: { [id]: { hiddenFromDashboard: !current.accounts[id]?.hiddenFromDashboard } } })
    }
    if (setting === "reset")
      await source.update({ ...structuredClone(DEFAULT_PREFERENCES), accounts: current.accounts })
  } catch {
    ui.toast.show({
      title: "CPA settings",
      message: "Could not load or save settings. Check the connection and try again.",
    })
  }
}
