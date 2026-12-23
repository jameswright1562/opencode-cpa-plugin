import { For, Show, type JSX } from "solid-js"
import { quotaLabel, quotaPercent, resetExpiryLines, resetsLabel } from "../../quota"
import type { CpaAccount, QuotaSnapshot } from "../../cpaData"
import { QuotaBar } from "./QuotaBar"
import type { CpaPreferences } from "../../preferences"
import { accountDisplayName } from "../../accountPreferences"
import { ModelList } from "./ModelList"
export function AccountCard(props: {
  account: CpaAccount
  quota?: QuotaSnapshot
  now: number
  refreshing: boolean
  error?: string
  status?: string
  onRefresh: () => void
  preferences: CpaPreferences
  controls?: JSX.Element
}) {
  const windows = () =>
    (props.quota?.windows ?? []).filter((window) => window.usedPercent !== undefined || window.resetsAt !== undefined)
  const exhausted = () => windows().some((window) => quotaPercent(window.usedPercent) === 100)
  const name = () => accountDisplayName(props.account, props.preferences)
  const state = () => (props.account.disabled ? "Disabled" : exhausted() ? "Limit reached" : "Active")
  return (
    <article class="cpa-account" aria-label={`${props.account.slug} account`}>
      <header class="cpa-account-header">
        <span class="cpa-avatar" aria-hidden="true">
          {name().slice(0, 2).toUpperCase()}
        </span>
        <div class="cpa-account-identity">
          <div class="cpa-account-title">
            <h4>{name()}</h4>
            <span class="cpa-plan">{props.account.planType || "Plan unknown"}</span>
          </div>
          <p class="cpa-muted">{props.preferences.hideEmails ? "Email hidden" : props.account.email}</p>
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
          when={windows().length}
          fallback={
            <p class="cpa-muted">
              5-hour and weekly limits are not reported for this sign-in. Request token totals are in the summary above.
            </p>
          }
        >
          <For each={windows()}>
            {(window) => (
              <QuotaBar
                window={window}
                label={quotaLabel(window.name)}
                accountName={props.account.slug}
                now={props.now}
                quotaDisplay={props.preferences.quotaDisplay}
                warningPercent={props.preferences.warningPercent}
                criticalPercent={props.preferences.criticalPercent}
              />
            )}
          </For>
        </Show>
      </div>
      <Show when={resetsLabel(props.quota?.availableResets)}>
        {(label) => (
          <div class="cpa-resets">
            <p>{label()}</p>
            <For each={resetExpiryLines(props.quota?.resetCredits, props.now)}>
              {(line) => <p class="cpa-muted">{line}</p>}
            </For>
          </div>
        )}
      </Show>

      <ModelList
        models={props.account.providerModels ?? props.account.models}
        accountName={props.account.slug}
        mode={props.preferences.modelList}
      />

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
      {props.controls}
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
