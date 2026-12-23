import type { CpaAccount, QuotaSnapshot, UsageTotals } from "./cpaData"
import type { CpaPreferences } from "./preferences"
import { formatReset, quotaLabel, resetExpiryLines, resetsLabel } from "./quota"
import { displayedQuotaPercent } from "./quotaDisplay"
import { accountDisplayName, visibleAccounts, usagePeriodLabel } from "./accountPreferences"
import { quotaPercent } from "./quota"

const count = (value: number | undefined) => (value === undefined ? "unavailable" : value.toLocaleString())

/** Plain-text rendering shared by the real TUI and its browser preview. No DOM or host dependencies. */
export function formatTuiSummary(input: {
  accounts: CpaAccount[]
  quotas: Record<string, QuotaSnapshot>
  total?: UsageTotals
  loading: boolean
  errors: string[]
  preferences: CpaPreferences
  now: number
}): string {
  if (input.loading) return "CPA: loading accounts…"
  const lines: string[] = []
  if (input.errors.length) lines.push("CPA: some data is unavailable.", ...input.errors, "")
  const accounts = visibleAccounts(input.accounts, input.preferences, input.quotas)
  lines.push(
    `CPA accounts: ${accounts.length}${accounts.length !== input.accounts.length ? ` shown of ${input.accounts.length}` : ""}`,
  )
  if (!accounts.length && !input.errors.length)
    lines.push(
      input.accounts.length
        ? "Accounts are hidden by display preferences. Use /cpa-settings to show them."
        : "No accounts connected.",
    )
  for (const account of accounts) {
    if (!input.preferences.compact) lines.push("")
    lines.push(
      `${accountDisplayName(account, input.preferences)}${input.preferences.hideEmails ? "" : ` <${account.email}>`} (${account.planType})${account.disabled ? " — DISABLED" : ""}`,
    )
    const windows = input.quotas[account.id]?.windows
    if (!windows?.length) lines.push("  Quota unavailable")
    for (const window of windows ?? []) {
      const amount = displayedQuotaPercent(window.usedPercent, input.preferences.quotaDisplay)
      const value = amount === undefined ? "unknown" : `${Math.round(amount)}% ${input.preferences.quotaDisplay}`
      const used = quotaPercent(window.usedPercent)
      const severity =
        used !== undefined && used >= input.preferences.criticalPercent
          ? " [critical]"
          : used !== undefined && used >= input.preferences.warningPercent
            ? " [warning]"
            : ""
      lines.push(`  ${quotaLabel(window.name)}: ${value}${severity} · ${formatReset(window.resetsAt, input.now)}`)
    }
    const resets = resetsLabel(input.quotas[account.id]?.availableResets)
    if (resets) lines.push(`  ${resets}`)
    for (const line of resetExpiryLines(input.quotas[account.id]?.resetCredits, input.now)) lines.push(`    ${line}`)
    if (input.preferences.modelList !== "hidden")
      lines.push(
        `  Models: ${input.preferences.modelList === "collapsed" ? (account.providerModels ?? account.models).length : (account.providerModels ?? account.models).length ? (account.providerModels ?? account.models).join(", ") : "none exposed"}`,
      )
  }
  lines.push(
    "",
    `${usagePeriodLabel(input.preferences.range)}: ${count(input.total?.requests)} requests · ${count(input.total?.totalTokens)} tokens · ${count(input.total?.failed)} failed`,
  )
  return lines.join("\n")
}
