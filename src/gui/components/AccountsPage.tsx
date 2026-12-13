import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import type { CpaAccount, CpaDataSource } from "../../cpaData"
import { useCpaData } from "../../useCpaData"
import styles from "../accounts.css?inline"
import { AccountCard } from "./AccountCard"
import { UsageSummary } from "./UsageSummary"
import type { PreferencesController } from "../../preferences"
import { visibleAccounts } from "../../accountPreferences"

export function AccountsPage(props: {
  loader: CpaDataSource
  title: string
  description: string
  showUsage?: boolean
  preferences: PreferencesController
  manageAccounts?: boolean
  accountControls?: (account: CpaAccount) => JSX.Element
  onOpenSettings?: () => void
  controls?: JSX.Element
  scrollable?: boolean
}) {
  const prefs = () => props.preferences.value()
  const data = useCpaData(props.loader, { includeUsage: props.showUsage, preferences: prefs })
  const [now, setNow] = createSignal(Date.now())
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    onCleanup(() => clearInterval(timer))
  })
  const rows = () => visibleAccounts(data.accounts(), prefs(), data.quotas(), props.manageAccounts)
  const active = () => rows().filter((account) => !account.disabled).length
  return (
    <section
      class="cpa-view"
      classList={{ "is-compact": prefs().compact, "is-panel": props.scrollable }}
      aria-label={props.title}
      aria-busy={data.loading()}
      tabIndex={props.scrollable ? 0 : undefined}
    >
      <style>{styles}</style>
      <header class="cpa-page-header">
        <div>
          <h2>{props.title}</h2>
          <p class="cpa-muted">{props.description}</p>
        </div>
        <div class="cpa-page-actions">
          <Show when={props.onOpenSettings}>
            <button class="cpa-button" type="button" onClick={props.onOpenSettings}>
              Settings
            </button>
          </Show>
          <button class="cpa-button" type="button" disabled={data.reloading()} onClick={() => void data.reload()}>
            <span aria-hidden="true">↻</span> {data.reloading() ? "Loading…" : "Reload data"}
          </button>
        </div>
      </header>

      {props.controls}

      <Show when={props.preferences.error()}>
        <div class="cpa-notice" role="alert">
          <strong>Preferences need attention</strong>
          <p>{props.preferences.error()}</p>
          <button type="button" class="cpa-button" onClick={() => void props.preferences.reload()}>
            Reload preferences
          </button>
        </div>
      </Show>

      <Show when={data.errors().length}>
        <div class="cpa-notice" role="alert">
          <strong>Some data is unavailable</strong>
          <For each={data.errors()}>{(error) => <p>{error}</p>}</For>
          <button class="cpa-button" type="button" disabled={data.reloading()} onClick={() => void data.reload()}>
            Retry
          </button>
        </div>
      </Show>

      <Show when={props.showUsage}>
        <UsageSummary
          total={data.total()}
          range={prefs().range}
          loading={data.loading()}
          unavailable={data.usageLoadFailed()}
        />
      </Show>

      <div class="cpa-section-heading">
        <h3>
          Accounts{" "}
          <Show when={!data.loading()}>
            <span class="cpa-count">{rows().length}</span>
          </Show>
        </h3>
        <span class="cpa-muted">
          {data.loading() ? "Connecting…" : data.accountLoadFailed() ? "Last known accounts" : `${active()} active`}
        </span>
      </div>

      <Show
        when={!data.loading()}
        fallback={
          <div class="cpa-empty" role="status">
            <strong>Loading your accounts…</strong>
            <p class="cpa-muted">Fetching account details and quota windows.</p>
          </div>
        }
      >
        <Show
          when={rows().length}
          fallback={
            <Show when={!data.accountLoadFailed()}>
              <div class="cpa-empty">
                <strong>{data.accounts().length ? "No accounts shown" : "No accounts connected"}</strong>
                <p class="cpa-muted">
                  {data.accounts().length
                    ? "Your display preferences hide these accounts. Show them again in CPA Settings."
                    : "Add a CPA account file to your configured accounts folder. It will appear here once OpenCode picks it up."}
                </p>
              </div>
            </Show>
          }
        >
          <div class="cpa-account-list">
            <For each={rows()}>
              {(account) => (
                <AccountCard
                  account={account}
                  quota={data.quotas()[account.id]}
                  now={now()}
                  refreshing={!!data.refreshing()[account.id]}
                  error={data.accountErrors()[account.id]}
                  status={data.accountStatus()[account.id]}
                  onRefresh={() => void data.refreshAccount(account)}
                  preferences={prefs()}
                  controls={props.accountControls?.(account)}
                />
              )}
            </For>
          </div>
        </Show>
      </Show>
      <Show when={data.updatedAt()}>
        <p class="cpa-updated cpa-muted">
          Data loaded {new Date(data.updatedAt()!).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
          {prefs().refreshIntervalSeconds
            ? ` Polling every ${prefs().refreshIntervalSeconds} seconds.`
            : " Polling off; live server events still update data."}
        </p>
      </Show>
    </section>
  )
}
