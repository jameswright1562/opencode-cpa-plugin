import { Command, ComposerPill, MenuItem, Panel, SettingsPage, TitlebarItem, type Plugin } from "@opencode/plugin/gui"
import { createSignal, onMount } from "solid-js"
import { Cpa } from "../rpc"
import type { definition } from "./pluginDefinition"
import { Dashboard } from "./Dashboard"
import { Settings } from "./Settings"
import { LogsPanel } from "./components/LogsPanel"
import type { CpaAccount, CpaDataSource, QuotaSnapshot, UsageTotals } from "../cpaData"
import type { PreferencesSource } from "../preferences"
import { usePreferences } from "../usePreferences"
import type { ManagementSource } from "../managementData"
import { normalizeLogLine } from "../pluginLog"

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const loader: CpaDataSource = {
    accounts: async () => ((await ctx.client.rpc(Cpa).accounts({})) as unknown as { accounts: CpaAccount[] }).accounts,
    overview: async (range = "7d") =>
      (await ctx.client.rpc(Cpa).overview({ range })) as unknown as { total?: UsageTotals },
    quota: async () => ((await ctx.client.rpc(Cpa).quota({})) as unknown as { snapshots: QuotaSnapshot[] }).snapshots,
    refreshAccount: async (accountID: string) => ctx.client.rpc(Cpa).refreshAccount({ accountID }),
    subscribe: (onChange) => {
      const stopUsage = ctx.client.rpc(Cpa).events.on("usage.updated", onChange)
      const stopAccount = ctx.client.rpc(Cpa).events.on("account.updated", onChange)
      return () => {
        stopUsage()
        stopAccount()
      }
    },
  }

  const preferenceSource: PreferencesSource = {
    get: () => ctx.client.rpc(Cpa).getPreferences({}),

    setQuotaDisplay: (quotaDisplay) => ctx.client.rpc(Cpa).setQuotaDisplay({ quotaDisplay }),
    update: (patch) => ctx.client.rpc(Cpa).updatePreferences(patch),

    subscribe: (onChange) => ctx.client.rpc(Cpa).events.on("preferences.updated", onChange),
  }

  const management: ManagementSource = {
    getManagement: async () =>
      (await ctx.client.rpc(Cpa).getManagement({})) as unknown as Awaited<
        ReturnType<ManagementSource["getManagement"]>
      >,
    updateProvider: (input) => ctx.client.rpc(Cpa).updateProvider(input),
    importAccount: (input) => ctx.client.rpc(Cpa).importAccount(input),
    signInChatGpt: () => ctx.client.rpc(Cpa).signInChatGpt({}),
    removeAccount: (input) => ctx.client.rpc(Cpa).removeAccount(input),
    checkAccount: async (input) =>
      (await ctx.client.rpc(Cpa).checkAccount(input)) as unknown as Awaited<
        ReturnType<ManagementSource["checkAccount"]>
      >,
    subscribe: (onChange) => ctx.client.rpc(Cpa).events.on("account.updated", onChange),
  }

  function DashboardView() {
    const preferences = usePreferences(preferenceSource)

    return <Dashboard loader={loader} preferences={preferences} onOpenSettings={() => ctx.layout.settings("cpa")} />
  }

  function SettingsView() {
    const preferences = usePreferences(preferenceSource)

    return <Settings loader={loader} preferences={preferences} management={management} />
  }

  function LogsView() {
    return (
      <LogsPanel
        load={async () => {
          const result = (await ctx.client.rpc(Cpa).logs({})) as { lines?: unknown[] }
          return (result.lines ?? []).flatMap((line) => {
            const normalized = normalizeLogLine(line)
            return normalized ? [normalized] : []
          })
        }}
        subscribe={(onLine) =>
          ctx.client.rpc(Cpa).events.on("log.added", (event) => {
            const line = normalizeLogLine(event.data)
            if (line) onLine(line)
          })
        }
      />
    )
  }

  const [healthy, setHealthy] = createSignal<number | undefined>(undefined)
  const loadHealthy = async () => {
    try {
      const rows = await loader.accounts()
      setHealthy(rows.filter((r) => !r.disabled).length)
    } catch {
      setHealthy(undefined)
    }
  }
  onMount(loadHealthy)
  const stopUsage = ctx.client.rpc(Cpa).events.on("usage.updated", () => void loadHealthy())
  const stopAccount = ctx.client.rpc(Cpa).events.on("account.updated", () => void loadHealthy())

  ctx.add(
    Command,
    (): Command => ({
      id: "open-dashboard",
      title: ctx.t("command.open"),
      group: ctx.t("command.group"),
      bind: "mod+shift+c",
      slash: { name: "cpa" },
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.toggle(`${ctx.id}:main`, session)
      },
    }),
  )

  ctx.add(
    Command,
    (): Command => ({
      id: "open-logs",
      title: ctx.t("logs.command"),
      group: ctx.t("command.group"),
      slash: { name: "cpa-logs" },
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(`${ctx.id}:logs`, session)
      },
    }),
  )

  ctx.add(
    MenuItem,
    (): MenuItem => ({
      menu: "session.panel",
      id: "open",
      title: ctx.t("panel.title"),
      icon: ctx.icons.logo,
      keybind: `${ctx.id}.open-dashboard`,
      order: 40,
      opened: !!ctx.sessions.current() && ctx.layout.state(`${ctx.id}:main`, ctx.sessions.current()!) !== "closed",
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(`${ctx.id}:main`, session)
      },
    }),
  )

  ctx.add(
    MenuItem,
    (): MenuItem => ({
      menu: "session.panel",
      id: "logs",
      title: ctx.t("logs.title"),
      icon: ctx.icons.logo,
      keybind: `${ctx.id}.open-logs`,
      order: 41,
      opened: !!ctx.sessions.current() && ctx.layout.state(`${ctx.id}:logs`, ctx.sessions.current()!) !== "closed",
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(`${ctx.id}:logs`, session)
      },
    }),
  )

  ctx.add(Panel, {
    id: "main",
    region: "side",
    width: 420,
    mobile: {
      get title() {
        return ctx.t("panel.title")
      },
      order: 45,
      kind: "menu",
      icon: ctx.icons.logo,
    },
    list: (input) =>
      input.open.includes("main")
        ? [
            {
              id: "main",
              fallback: true,
              get title() {
                return ctx.t("panel.title")
              },
            },
          ]
        : [],
    render: () => <DashboardView />,
  })

  ctx.add(Panel, {
    id: "logs",
    region: "side",
    width: 420,
    mobile: {
      get title() {
        return ctx.t("logs.title")
      },
      order: 46,
      kind: "menu",
      icon: ctx.icons.logo,
    },
    list: (input) =>
      input.open.includes("logs")
        ? [
            {
              id: "logs",
              fallback: true,
              get title() {
                return ctx.t("logs.title")
              },
            },
          ]
        : [],
    render: () => <LogsView />,
  })

  ctx.add(SettingsPage, {
    id: "cpa",
    icon: ctx.icons.logo,
    get title() {
      return ctx.t("settings.title")
    },
    render: () => <SettingsView />,
  })

  ctx.add(
    TitlebarItem,
    (): TitlebarItem => ({
      id: "status",
      label: ctx.t("titlebar.status"),
      icon: ctx.icons.logo,
      run: () => ctx.layout.settings("cpa"),
    }),
  )

  ctx.add(ComposerPill, {
    id: "accounts",
    show: () => {
      const count = healthy()
      if (count === undefined) return undefined
      const base = {
        icon: ctx.icons.logo,
        label: `${count} CPA ${count === 1 ? "account" : "accounts"}`,
        title: ctx.t("panel.title"),
        run: () => ctx.layout.settings("cpa"),
      }
      return count === 0 ? { ...base, tone: "danger" as const } : base
    },
  })

  return () => {
    stopUsage()
    stopAccount()
  }
}
