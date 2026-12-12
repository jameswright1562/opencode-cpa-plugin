import { Plugin } from "@opencode/plugin/tui"
import { createSignal, onMount } from "solid-js"
import { Cpa } from "./rpc"

type AccountRow = { slug: string; email: string; planType: string; disabled?: string; models: string[] }
type Overview = { total?: { requests?: number; totalTokens?: number; failed?: number; costUsd?: number } }

export default Plugin.define({
  id: "cpa.tui",
  setup(context) {
    const rpc = () => context.client.rpc(Cpa)

    function useSummary() {
      const [text, setText] = createSignal("CPA: loading…")
      onMount(async () => {
        try {
          const accounts = ((await rpc().accounts({})) as unknown as { accounts: AccountRow[] }).accounts
          const overview = (await rpc().overview({})) as unknown as Overview
          const total = overview.total
          setText(
            [
              `CPA accounts: ${accounts.length}`,
              ...accounts.map(
                (a) =>
                  `  ${a.slug} <${a.email}> (${a.planType})${a.disabled ? " DISABLED" : ""} — ${a.models.length} models`,
              ),
              `7d requests: ${total?.requests ?? 0} · tokens: ${total?.totalTokens ?? 0} · failed: ${total?.failed ?? 0}`,
            ].join("\n"),
          )
        } catch {
          setText("CPA: server unreachable")
        }
      })
      return text
    }

    function Dashboard() {
      const text = useSummary()
      return (
        <box flexDirection="column" padding={1}>
          <text fg={context.theme.text.base}>CPA Usage</text>
          <text fg={context.theme.text.muted}>{text()}</text>
        </box>
      )
    }

    function SidebarSummary() {
      const text = useSummary()
      return <text fg={context.theme.text.muted}>{text()}</text>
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
      ],
    }))

    return () => {
      unregisterRoute()
      unregisterSlot()
    }
  },
})
