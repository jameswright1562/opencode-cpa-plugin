import type { CpaPreferences } from "./preferences"

export function displayedQuotaPercent(
  usedPercent: number | undefined,
  mode: CpaPreferences["quotaDisplay"],
): number | undefined {
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) {
    return undefined
  }

  const used = Math.min(100, Math.max(0, usedPercent))

  return mode === "remaining" ? 100 - used : used
}
