import type { UsageTotals } from "../../cpaData"
import type { CpaPreferences } from "../../preferences"
import { usagePeriodLabel } from "../../accountPreferences"

export function UsageSummary(props: {
  total?: UsageTotals
  range: CpaPreferences["range"]
  loading: boolean
  unavailable: boolean
}) {
  const number = (value: number | undefined) =>
    props.loading
      ? "…"
      : value === undefined
        ? "Not available"
        : value >= 1_000_000
          ? new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 }).format(value)
          : value.toLocaleString()
  return (
    <section class="cpa-usage" aria-label={`Usage: ${usagePeriodLabel(props.range)}`}>
      <div class="cpa-section-heading">
        <h3>{usagePeriodLabel(props.range)}</h3>
        <span class="cpa-muted">{props.unavailable ? "Last known totals" : "Across all accounts"}</span>
      </div>
      <dl class="cpa-stat-grid">
        <div>
          <dt>Requests</dt>
          <dd title={props.total?.requests?.toLocaleString()}>{number(props.total?.requests)}</dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd title={props.total?.totalTokens?.toLocaleString()}>{number(props.total?.totalTokens)}</dd>
        </div>
        <div>
          <dt>Failed requests</dt>
          <dd title={props.total?.failed?.toLocaleString()}>{number(props.total?.failed)}</dd>
        </div>
      </dl>
    </section>
  )
}
