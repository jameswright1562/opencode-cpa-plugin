import { Show } from "solid-js"
import type { CpaPreferences } from "../../preferences"
import { displayedQuotaPercent } from "../../quotaDisplay"
import { formatReset, quotaPercent } from "../../quota"
import type { QuotaWindow } from "../../cpaData"

export function QuotaBar(props: {
  window: QuotaWindow
  label: string
  accountName: string
  now: number
  quotaDisplay: CpaPreferences["quotaDisplay"]
  warningPercent: number
  criticalPercent: number
}) {
  const used = () => quotaPercent(props.window.usedPercent)

  const displayed = () => displayedQuotaPercent(props.window.usedPercent, props.quotaDisplay)

  const remaining = () => props.quotaDisplay === "remaining"

  return (
    <div
      class="cpa-quota"
      classList={{
        "is-warning": (used() ?? 0) >= props.warningPercent,
        "is-critical": (used() ?? 0) >= props.criticalPercent,
      }}
    >
      <div class="cpa-quota-label">
        <span>{props.label}</span>

        <strong>{displayed() === undefined ? "Unknown" : `${Math.round(displayed()!)}% ${props.quotaDisplay}`}</strong>
      </div>

      <Show
        when={displayed() !== undefined}
        fallback={<div class="cpa-unknown-quota" aria-label="Quota unavailable" />}
      >
        <meter
          min={0}
          max={100}
          value={displayed()}
          low={remaining() ? 100 - props.criticalPercent : props.warningPercent}
          high={remaining() ? 100 - props.warningPercent : props.criticalPercent}
          optimum={remaining() ? 100 : 0}
          aria-label={`${props.accountName}: ${props.label} ${props.quotaDisplay}`}
        />
      </Show>

      <span class="cpa-muted cpa-reset">{formatReset(props.window.resetsAt, props.now)}</span>
    </div>
  )
}
