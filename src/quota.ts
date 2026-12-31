import type { QuotaSnapshot } from "./cpaData"

export function quotaPercent(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : undefined
}

export function quotaLabel(name: string): string {
  if (name === "primary") return "5-hour quota"
  if (name === "secondary") return "Weekly quota"
  return name
}

/** "2 resets available", or undefined when the account reported no count. Zero is a real count and is shown. */
export function resetsLabel(count: number | undefined): string | undefined {
  if (count === undefined || !Number.isFinite(count) || count < 0) return undefined
  return `${count} ${count === 1 ? "reset" : "resets"} available`
}

/** When a banked reset expires: "in 2d 4h", "in 35m", a date beyond two days, "expired", or "no expiry". */
export function formatExpiry(credit: { expiresAt?: number; noExpiry?: boolean }, now: number): string | undefined {
  if (credit.noExpiry) return "no expiry"
  const at = credit.expiresAt
  if (at === undefined || !Number.isFinite(at)) return undefined
  const diff = at - now
  if (diff <= 0) return "expired"
  const minutes = Math.ceil(diff / 60_000)
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `in ${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`
  return new Date(at).toLocaleDateString([], { month: "short", day: "numeric" })
}

/** One line per banked reset, soonest first: "Expires in 2d 4h". Credits with unknown expiry are skipped. */
export function resetExpiryLines(
  credits: { title?: string; expiresAt?: number; noExpiry?: boolean }[] | undefined,
  now: number,
): string[] {
  return (credits ?? []).flatMap((credit) => {
    const when = formatExpiry(credit, now)
    if (!when) return []
    const text = when === "no expiry" ? "No expiry" : when === "expired" ? "Expired" : `Expires ${when}`
    return [`${credit.title ? `${credit.title} · ` : ""}${text}`]
  })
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

/** How long ago a reading was taken, in the same short units as reset times. */
export function formatAge(ts: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - ts) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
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
