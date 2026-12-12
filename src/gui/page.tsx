import { usePlugin } from "@opencode/plugin/gui"
import { createSignal, For, onMount, onCleanup, Show } from "solid-js"
import type { definition } from "./definition"

export type AccountRow = {
  id: string
  slug: string
  email: string
  planType: string
  disabled?: string
  models: string[]
  expiresAt?: number
}

export type QuotaWindow = { name: string; usedPercent?: number; resetsAt?: number }
export type QuotaSnapshot = { key: string; ts: number; planType?: string; windows: QuotaWindow[] }

export type Loader = {
  accounts(): Promise<AccountRow[]>
  overview(): Promise<{ total?: { requests?: number; totalTokens?: number; failed?: number } }>
  quota(): Promise<QuotaSnapshot[]>
  refreshAccount(accountID: string): Promise<unknown>
}

function fmtReset(resetsAt: number | undefined, now: number): string {
  if (!resetsAt) return "reset unknown"
  const diff = resetsAt - now
  const when = new Date(resetsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  if (diff <= 0) return `reset ${when} (due)`
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `resets in ${mins}m (${when})`
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `resets in ${hours}h ${mins % 60}m (${when})`
  return `resets ${new Date(resetsAt).toLocaleDateString([], { month: "short", day: "numeric" })} ${when}`
}

function quotaText(snap: QuotaSnapshot | undefined, now: number): string {
  if (!snap) return "quota unknown"
  const parts = snap.windows.map((w) => {
    const label = w.name === "primary" ? "5h" : w.name === "secondary" ? "weekly" : w.name
    return `${label} ${w.usedPercent ?? "?"}% ${fmtReset(w.resetsAt, now)}`
  })
  return parts.join(" · ")
}

function useQuota(loader: Loader) {
  const [byAccount, setByAccount] = createSignal<Record<string, QuotaSnapshot>>({})
  const [now, setNow] = createSignal(Date.now())
  const load = async () => {
    try {
      const rows = await loader.quota()
      const map: Record<string, QuotaSnapshot> = {}
      for (const row of rows) {
        const accountID = row.key.split("/")[2]
        if (accountID) map[accountID] = row
      }
      setByAccount(map)
    } catch {
      // keep last known quotas
    }
  }
  onMount(() => {
    void load()
    const timer = setInterval(() => {
      setNow(Date.now())
      void load()
    }, 30_000)
    onCleanup(() => clearInterval(timer))
  })
  return { byAccount, now }
}

export function Dashboard(props: { sessionID: string; loader: Loader }) {
  const [accounts, setAccounts] = createSignal<AccountRow[]>([])
  const [total, setTotal] = createSignal<{ requests?: number; totalTokens?: number; failed?: number }>()
  const [error, setError] = createSignal("")
  const quota = useQuota(props.loader)
  onMount(async () => {
    try {
      const [rows, overview] = await Promise.all([props.loader.accounts(), props.loader.overview()])
      setAccounts(rows)
      setTotal(overview.total)
    } catch {
      setError("CPA server unreachable")
    }
  })
  return (
    <div style={{ color: "inherit", "font-family": "inherit" }}>
      <h2 style={{ color: "inherit" }}>CPA Usage</h2>
      <Show when={error()}>
        <p style={{ color: "inherit" }}>{error()}</p>
      </Show>
      <p style={{ color: "inherit" }}>
        Last 7 days: {total()?.requests ?? 0} requests · {total()?.totalTokens ?? 0} tokens · {total()?.failed ?? 0}{" "}
        failed
      </p>
      <For each={accounts()}>
        {(a) => (
          <div style={{ color: "inherit" }}>
            <strong>{a.slug}</strong> {a.email} ({a.planType}){a.disabled ? " — DISABLED" : ""} — {a.models.length}{" "}
            models
            <br />
            {quotaText(quota.byAccount()[a.id], quota.now())}
          </div>
        )}
      </For>
    </div>
  )
}

export function CpaSettings(props: { loader: Loader }) {
  const ctx = usePlugin<typeof definition>()
  const [accounts, setAccounts] = createSignal<AccountRow[]>([])
  const [status, setStatus] = createSignal("")
  const quota = useQuota(props.loader)
  const load = async () => setAccounts(await props.loader.accounts().catch(() => []))
  onMount(load)
  const ui = ctx.ui
  return (
    <ui.SettingsLayout title={ctx.t("settings.title")} description={ctx.t("settings.description")}>
      <ui.SettingsSection title={ctx.t("settings.accounts")}>
        <For each={accounts()}>
          {(a) => (
            <ui.SettingsRow
              id={`cpa-acct-${a.slug}`}
              title={`${a.email} (${a.planType})${a.disabled ? " — disabled" : ""}`}
              description={`${quotaText(quota.byAccount()[a.id], quota.now())} · Models: ${a.models.join(", ")}`}
            >
              <ui.Button
                size="small"
                onClick={async () => {
                  setStatus(`Refreshing ${a.email}…`)
                  await props.loader.refreshAccount(a.id).catch(() => undefined)
                  await load()
                  setStatus(`Refreshed ${a.email}`)
                }}
              >
                {ctx.t("settings.refresh")}
              </ui.Button>
            </ui.SettingsRow>
          )}
        </For>
      </ui.SettingsSection>
      <Show when={status()}>
        <p>{status()}</p>
      </Show>
    </ui.SettingsLayout>
  )
}
