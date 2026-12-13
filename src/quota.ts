import type { QuotaSnapshot } from "./cpaData"

export function quotaPercent(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : undefined
}

export function quotaLabel(name: string): string {
  if (name === "primary") return "5-hour quota"
  if (name === "secondary") return "Weekly quota"
  return name
}

export function formatReset(resetsAt: number | undefined, now: number): string {
  if (resetsAt === undefined || !Number.isFinite(resetsAt)) return "Reset time unavailable"
  const diff = resetsAt - now
  if (diff <= 0) return "Reset due"
  const minutes = Math.ceil(diff / 60_000)
  if (minutes < 60) return `Resets in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `Resets in ${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`
  return `Resets ${new Date(resetsAt).toLocaleDateString([], { month: "short", day: "numeric" })}`
}

/** Prefer the account-wide snapshot over model-specific snapshots, regardless of scan order. */
export function quotasByAccount(rows: QuotaSnapshot[]): Record<string, QuotaSnapshot> {
  const result: Record<string, QuotaSnapshot> = {}
  for (const row of rows) {
    const parts = row.key.split("/")
    if (parts[0] !== "quota" || parts[1] !== "latest" || !parts[2]) continue
    const id = parts[2]
    const previous = result[id]
    const accountWide = parts.slice(3).join("/") === ""
    const previousAccountWide = previous?.key.split("/").slice(3).join("/") === ""
    if (
      !previous ||
      (accountWide && !previousAccountWide) ||
      (accountWide === previousAccountWide && row.ts > previous.ts)
    ) {
      result[id] = row
    }
  }
  return result
}
