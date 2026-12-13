import type { UsageTotals } from "../types"

export function UsageSummary(props: { total?: UsageTotals; loading: boolean; unavailable: boolean }) {
  const number = (value: number | undefined) =>
    props.loading ? "…" : value === undefined ? "Not available" : value.toLocaleString()
  return (
    <section class="cpa-usage" aria-label="Usage in the last 7 days">
      <div class="cpa-section-heading">
        <h3>Last 7 days</h3>
        <span class="cpa-muted">{props.unavailable ? "Last known totals" : "Across all accounts"}</span>
      </div>
      <dl class="cpa-stat-grid">
        <div>
          <dt>Requests</dt>
          <dd>{number(props.total?.requests)}</dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd>{number(props.total?.totalTokens)}</dd>
        </div>
        <div>
          <dt>Failed requests</dt>
          <dd>{number(props.total?.failed)}</dd>
        </div>
      </dl>
    </section>
  )
}
