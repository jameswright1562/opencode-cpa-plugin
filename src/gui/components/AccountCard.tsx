import { For, Show } from "solid-js"
import { quotaLabel, quotaPercent } from "../quota"
import type { CpaAccount, QuotaSnapshot } from "../types"
import { QuotaBar } from "./QuotaBar"

export function AccountCard(props: {
  account: CpaAccount
  quota?: QuotaSnapshot
  now: number
  refreshing: boolean
  error?: string
  status?: string
  onRefresh: () => void
}) {
  const exhausted = () => props.quota?.windows.some((window) => quotaPercent(window.usedPercent) === 100)
  const state = () => (props.account.disabled ? "Disabled" : exhausted() ? "Limit reached" : "Active")
  return (
    <article class="cpa-account" aria-label={`${props.account.slug} account`}>
      <header class="cpa-account-header">
        <span class="cpa-avatar" aria-hidden="true">
          {props.account.slug.slice(0, 2).toUpperCase()}
        </span>
        <div class="cpa-account-identity">
          <div class="cpa-account-title">
            <h4>{props.account.slug}</h4>
            <span class="cpa-plan">{props.account.planType || "Plan unknown"}</span>
          </div>
          <p class="cpa-muted">{props.account.email}</p>
        </div>
        <span
          class="cpa-badge"
          classList={{
            "is-disabled": !!props.account.disabled,
            "is-limited": !props.account.disabled && !!exhausted(),
          }}
        >
          <span aria-hidden="true" />
          {state()}
        </span>
      </header>

      <Show when={props.account.disabled}>
        <p class="cpa-disabled-reason">{props.account.disabled}</p>
      </Show>

      <div class="cpa-quotas">
        <Show
          when={props.quota?.windows.length}
          fallback={<p class="cpa-muted">Quota information is not available yet.</p>}
        >
          <For each={props.quota?.windows}>
            {(window) => (
              <QuotaBar
                window={window}
                label={quotaLabel(window.name)}
                accountName={props.account.slug}
                now={props.now}
              />
            )}
          </For>
        </Show>
      </div>

      <div class="cpa-models">
        <span class="cpa-muted">Available models</span>
        <Show
          when={props.account.models.length}
          fallback={<p class="cpa-muted">No models discovered. Try refreshing this account.</p>}
        >
          <ul aria-label={`${props.account.slug} models`}>
            <For each={props.account.models}>{(model) => <li>{model}</li>}</For>
          </ul>
        </Show>
      </div>

      <footer class="cpa-account-footer">
        <span class="cpa-muted">
          {props.quota
            ? `Quota checked ${new Date(props.quota.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
            : "No quota snapshot"}
        </span>
        <button
          type="button"
          class="cpa-button"
          aria-label={`Refresh ${props.account.slug}`}
          disabled={props.refreshing}
          aria-busy={props.refreshing}
          onClick={props.onRefresh}
        >
          <span aria-hidden="true">↻</span> {props.refreshing ? "Refreshing…" : "Refresh account"}
        </button>
      </footer>
      <Show when={props.error}>
        <p class="cpa-feedback is-error" role="alert">
          {props.error}
        </p>
      </Show>
      <Show when={props.status}>
        <p class="cpa-feedback" role="status">
          {props.status}
        </p>
      </Show>
    </article>
  )
}
