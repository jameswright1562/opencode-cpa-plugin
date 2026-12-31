import type { CpaAccount, QuotaSnapshot, UsageTotals } from "./cpaData"
import type { CpaPreferences } from "./preferences"
import { quotasByAccount } from "./quota"
import { formatTuiSummary } from "./tuiSummary"

type AccountUsage = {
  accountID: string
  requests: number
  inputTokens: number
  cachedTokens: number
  outputTokens: number
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })

/**
 * The `/cpa-report` message. The agent gets everything it needs in one message, so it answers in a single model
 * call instead of calling a tool first. Emails stay out, like every agent-visible CPA output.
 */
export function formatAgentReport(input: {
  accounts: CpaAccount[]
  snapshots: QuotaSnapshot[]
  total?: UsageTotals
  byAccount: AccountUsage[]
  preferences: CpaPreferences
  refreshed: boolean
  request: string
  now: number
}) {
  const summary = formatTuiSummary({
    accounts: input.accounts,
    quotas: quotasByAccount(input.snapshots),
    total: input.total,
    loading: false,
    errors: [],
    preferences: { ...input.preferences, hideEmails: true, modelList: "collapsed", compact: true, range: "7d" },
    now: input.now,
  })
  const slugs = new Map(input.accounts.map((account) => [account.id, account.slug]))
  const usage = input.byAccount
    .filter((row) => row.requests > 0)
    .map((row) => {
      const cached = row.inputTokens > 0 ? Math.round((100 * row.cachedTokens) / row.inputTokens) : 0
      const name = slugs.get(row.accountID) ?? "removed account"
      return `  ${name}: ${row.requests} requests · ${compact.format(row.inputTokens)} input (${cached}% cached) · ${compact.format(row.outputTokens)} output`
    })
  const request = input.request.trim()
  return [
    `CPA report for the last 7 days. ${input.refreshed ? "Quotas were checked just now." : "Quotas are the latest stored readings."}`,
    summary,
    "",
    "Recorded usage by account:",
    ...(usage.length ? usage : ["  No requests recorded."]),
    "",
    "Summarise this for the user: which account has the most headroom, any warnings, and the next resets." +
      (request ? ` Also: ${request}` : ""),
  ].join("\n")
}
