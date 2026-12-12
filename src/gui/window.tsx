import { Command, ComposerPill, MenuItem, Panel, SettingsPage, TitlebarItem, type Plugin } from "@opencode/plugin/gui"
import { createSignal, onMount } from "solid-js"
import { Cpa } from "../rpc"
import type { definition } from "./definition"
import { CpaSettings, Dashboard, type AccountRow, type Loader, type QuotaSnapshot } from "./page"

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const loader: Loader = {
    accounts: async () => ((await ctx.client.rpc(Cpa).accounts({})) as unknown as { accounts: AccountRow[] }).accounts,
    overview: async () => (await ctx.client.rpc(Cpa).overview({})) as never,
    quota: async () => ((await ctx.client.rpc(Cpa).quota({})) as unknown as { snapshots: QuotaSnapshot[] }).snapshots,
    refreshAccount: async (accountID: string) => ctx.client.rpc(Cpa).refreshAccount({ accountID }),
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
    render: (props) => <Dashboard sessionID={props.session.id} loader={loader} />,
  })

  ctx.add(SettingsPage, {
    id: "cpa",
    icon: ctx.icons.logo,
    get title() {
      return ctx.t("settings.title")
    },
    render: () => <CpaSettings loader={loader} />,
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
