import type { CpaAccount, QuotaSnapshot } from "./cpaData"
import type { CpaPreferences } from "./preferences"
import { quotaPercent } from "./quota"

export function accountDisplayName(account: CpaAccount, preferences: CpaPreferences): string {
  return preferences.accounts[account.id]?.displayName?.trim() || account.slug
}

export function visibleAccounts(
  accounts: CpaAccount[],
  preferences: CpaPreferences,
  quotas: Record<string, QuotaSnapshot>,
  manage = false,
): CpaAccount[] {
  const rows = accounts.filter(
    (account) =>
      manage ||
      ((!account.disabled || preferences.showDisabledAccounts) &&
        !preferences.accounts[account.id]?.hiddenFromDashboard),
  )
  if (preferences.accountSort === "name")
    return rows.toSorted((a, b) => accountDisplayName(a, preferences).localeCompare(accountDisplayName(b, preferences)))
  if (preferences.accountSort === "quota") {
    const usage = (id: string) => {
      const values = (quotas[id]?.windows ?? [])
        .map((window) => quotaPercent(window.usedPercent))
        .filter((value): value is number => value !== undefined)
      return values.length ? Math.max(...values) : Infinity
    }
    return rows.toSorted(
      (a, b) =>
        Number(!!a.disabled) - Number(!!b.disabled) || usage(a.id) - usage(b.id) || a.slug.localeCompare(b.slug),
    )
  }
  return rows
}

export function usagePeriodLabel(range: CpaPreferences["range"]): string {
  return range === "today" ? "Today" : range === "30d" ? "Last 30 days" : "Last 7 days"
}
