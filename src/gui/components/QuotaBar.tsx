import { Show } from "solid-js"
import { formatReset, quotaPercent } from "../quota"
import type { QuotaWindow } from "../types"

export function QuotaBar(props: { window: QuotaWindow; label: string; accountName: string; now: number }) {
  const percent = () => quotaPercent(props.window.usedPercent)
  return (
    <div class="cpa-quota" classList={{ "is-warning": (percent() ?? 0) >= 70, "is-exhausted": percent() === 100 }}>
      <div class="cpa-quota-label">
        <span>{props.label}</span>
        <strong>{percent() === undefined ? "Unknown" : `${Math.round(percent()!)}% used`}</strong>
      </div>
      <Show when={percent() !== undefined} fallback={<div class="cpa-unknown-quota" aria-label="Quota unavailable" />}>
        <meter
          min={0}
          max={100}
          low={70}
          high={90}
          optimum={0}
          value={percent()}
          aria-label={`${props.accountName}: ${props.label} used`}
        />
      </Show>
      <span class="cpa-muted cpa-reset">{formatReset(props.window.resetsAt, props.now)}</span>
    </div>
  )
}
