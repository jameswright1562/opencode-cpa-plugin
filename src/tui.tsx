import { Plugin } from "@opencode/plugin/tui"
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { Cpa } from "./rpc"
import { type PreferencesSource, type PreferencesController } from "./preferences"
import { usePreferences } from "./usePreferences"
import type { CpaAccount, CpaDataSource, QuotaSnapshot, UsageTotals } from "./cpaData"
import { useCpaData } from "./useCpaData"
import { formatTuiSummary } from "./tuiSummary"
import { openTuiSettings } from "./tuiSettings"
import type { ManagementSource } from "./managementData"
import type { PluginLogLine } from "./pluginLog"

export default Plugin.define({
  id: "cpa.tui",
  setup(context) {
    const rpc = () => context.client.rpc(Cpa)
    const loader: CpaDataSource = {
      accounts: async () => ((await rpc().accounts({})) as unknown as { accounts: CpaAccount[] }).accounts,
      overview: async (range = "7d") => (await rpc().overview({ range })) as unknown as { total?: UsageTotals },
      quota: async () => ((await rpc().quota({})) as unknown as { snapshots: QuotaSnapshot[] }).snapshots,
      refreshAccount: (accountID) => rpc().refreshAccount({ accountID }),
      subscribe: (onChange) => {
        const stopUsage = rpc().events.on("usage.updated", onChange)
        const stopAccount = rpc().events.on("account.updated", onChange)
        return () => {
          stopUsage()
          stopAccount()
        }
      },
    }
    const preferenceSource: PreferencesSource = {
      get: () => rpc().getPreferences({}),
      setQuotaDisplay: (quotaDisplay) => rpc().setQuotaDisplay({ quotaDisplay }),
      update: (patch) => rpc().updatePreferences(patch),
      subscribe: (onChange) => rpc().events.on("preferences.updated", onChange),
    }

    const management: ManagementSource = {
      getManagement: async () =>
        (await rpc().getManagement({})) as unknown as Awaited<ReturnType<ManagementSource["getManagement"]>>,
      updateProvider: (input) => rpc().updateProvider(input),
      importAccount: (input) => rpc().importAccount(input),
      signInChatGpt: () => rpc().signInChatGpt({}),
      removeAccount: (input) => rpc().removeAccount(input),
      checkAccount: async (input) =>
        (await rpc().checkAccount(input)) as unknown as Awaited<ReturnType<ManagementSource["checkAccount"]>>,
    }

    function useSummary(preferences: PreferencesController) {
      const data = useCpaData(loader, { includeUsage: true, preferences: preferences.value })
      const [now, setNow] = createSignal(Date.now())
      onMount(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000)
        onCleanup(() => clearInterval(timer))
      })
      return () =>
        formatTuiSummary({
          accounts: data.accounts(),
          quotas: data.quotas(),
          total: data.total(),
          loading: data.loading(),
          errors: data.errors(),
          preferences: preferences.value(),
          now: now(),
        })
    }

    function Dashboard() {
      const preferences = usePreferences(preferenceSource)
      const text = useSummary(preferences)
      return (
        <scrollbox flexGrow={1} padding={1}>
          <text fg={context.theme.text.base}>CPA Usage</text>
          <text fg={context.theme.text.muted}>Configure display with /cpa-settings</text>
          <text fg={context.theme.text.muted}>{text()}</text>
          <Show when={preferences.error()}>
            <text fg={context.theme.text.base}>{preferences.error()}</text>
          </Show>
        </scrollbox>
      )
    }

    function SidebarSummary() {
      const preferences = usePreferences(preferenceSource)
      const text = useSummary(preferences)
      return (
        <text fg={context.theme.text.muted}>
          {text()}
          {preferences.error() ? `\n${preferences.error()}` : ""}
        </text>
      )
    }

    const unregisterRoute = context.ui.router.register({ name: "cpa", render: () => <Dashboard /> })
    const unregisterSlot = context.ui.slot({ append: "sidebar.content", render: () => <SidebarSummary /> })
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "cpa.open",
          title: "CPA dashboard",
          group: "CPA",
          palette: true,
          slash: { name: "cpa" },
          run: () => context.ui.router.navigate({ type: "plugin", name: "cpa" }),
        },
        {
          id: "cpa.settings",
          title: "CPA settings",
          group: "CPA",
          palette: true,
          slash: { name: "cpa-settings" },
          run: () =>
            void openTuiSettings(context, preferenceSource, loader.accounts, management, async () => {
              const result = (await rpc().logs({})) as { lines?: PluginLogLine[] }
              return result.lines ?? []
            }),
        },
      ],
    }))
    return () => {
      unregisterRoute()
      unregisterSlot()
    }
  },
})
