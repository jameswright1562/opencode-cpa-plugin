import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { CpaDataSource } from "../types"
import { useCpaData } from "../useCpaData"
import styles from "../accounts.css?inline"
import { AccountCard } from "./AccountCard"
import { UsageSummary } from "./UsageSummary"

export function AccountsPage(props: {
  loader: CpaDataSource
  title: string
  description: string
  showUsage?: boolean
}) {
  const data = useCpaData(props.loader, { includeUsage: props.showUsage })
  const [now, setNow] = createSignal(Date.now())
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    onCleanup(() => clearInterval(timer))
  })
  const active = () => data.accounts().filter((account) => !account.disabled).length
  return (
    <section class="cpa-view" aria-label={props.title} aria-busy={data.loading()}>
      <style>{styles}</style>
      <header class="cpa-page-header">
        <div>
          <h2>{props.title}</h2>
          <p class="cpa-muted">{props.description}</p>
        </div>
        <button class="cpa-button" type="button" disabled={data.reloading()} onClick={() => void data.reload()}>
          <span aria-hidden="true">↻</span> {data.reloading() ? "Loading…" : "Reload data"}
        </button>
      </header>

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
        <UsageSummary total={data.total()} loading={data.loading()} unavailable={data.usageLoadFailed()} />
      </Show>

      <div class="cpa-section-heading">
        <h3>
          Accounts{" "}
          <Show when={!data.loading()}>
            <span class="cpa-count">{data.accounts().length}</span>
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
          when={data.accounts().length}
          fallback={
            <Show when={!data.accountLoadFailed()}>
              <div class="cpa-empty">
                <strong>No accounts connected</strong>
                <p class="cpa-muted">
                  Add a CPA account file to your configured accounts folder. It will appear here once OpenCode picks it
                  up.
                </p>
              </div>
            </Show>
          }
        >
          <div class="cpa-account-list">
            <For each={data.accounts()}>
              {(account) => (
                <AccountCard
                  account={account}
                  quota={data.quotas()[account.id]}
                  now={now()}
                  refreshing={!!data.refreshing()[account.id]}
                  error={data.accountErrors()[account.id]}
                  status={data.accountStatus()[account.id]}
                  onRefresh={() => void data.refreshAccount(account)}
                />
              )}
            </For>
          </div>
        </Show>
      </Show>
      <Show when={data.updatedAt()}>
        <p class="cpa-updated cpa-muted">
          Data loaded {new Date(data.updatedAt()!).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
          Updates every 30 seconds.
        </p>
      </Show>
    </section>
  )
}
