import type { QuotaSnapshot, Store } from "./store"
import { quotaPercent } from "./quota"

/** Deliberately excludes credentials and email addresses from agent-visible data. */
export type UsageAccount = {
  id: string
  slug: string
  planType: string
  models: readonly string[]
  disabled?: string
  providerID?: string
  providerEnabled?: boolean
}

export type QuotaRefreshResult = { accountID: string; ok: boolean }
export type AccountUsageInput = { days?: number; model?: string; refresh?: boolean }

type UsageStore = Pick<Store, "byAccount" | "latestQuota">
type StoredQuota = QuotaSnapshot & { key: string }

/** Polling normally runs once per minute; older readings are not allocation advice. */
export const MAX_QUOTA_AGE_MS = 120_000

export const ACCOUNT_USAGE_TOOL_INPUT = {
  type: "object",
  additionalProperties: false,
  properties: {
    days: { type: "integer", minimum: 1, maximum: 365, description: "Recorded usage period; defaults to 7 days." },
    model: { type: "string", minLength: 1, description: "Exact model ID, without the provider prefix." },
    refresh: { type: "boolean", description: "Fetch current upstream quotas first. Defaults to true." },
  },
} as const

export const ACCOUNT_USAGE_TOOL_DESCRIPTION =
  "Compare every CPA account's recorded token usage, current quota windows, remaining percentages, reset times, " +
  "and provider-qualified model IDs before choosing an account for a subagent. Fetches live quotas by default; " +
  "unknown, stale, reset-due, disabled, and exhausted accounts are never recommended. " +
  "Does not spawn a subagent or change providers; pass the chosen model ID to a delegation tool that supports model selection."

function validateInput(input: AccountUsageInput) {
  const days = input.days ?? 7
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("days must be an integer from 1 to 365")
  if (input.model !== undefined && (typeof input.model !== "string" || !input.model.trim())) {
    throw new Error("model must be a non-empty model ID")
  }
  if (input.refresh !== undefined && typeof input.refresh !== "boolean") throw new Error("refresh must be a boolean")
  return { days, model: input.model?.trim(), refresh: input.refresh ?? true }
}

function quotaRows(rows: StoredQuota[], accountID: string, model?: string) {
  const prefix = `quota/latest/${accountID}/`
  return rows
    .filter((row) => row.key.startsWith(prefix))
    .filter((row) => {
      const scope = row.key.slice(prefix.length)
      return !scope || (model !== undefined && scope === model)
    })
    .map((row) => ({ ts: row.ts, windows: row.windows, model: row.key.slice(prefix.length) || null }))
}

const finiteCount = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0

/**
 * Reads only plugin-recorded telemetry. Availability is conservative advice, not
 * an upstream reservation: another process may consume quota after this check.
 * The caller supplies live refreshing so this module never handles auth tokens.
 */
export async function createAccountUsageReport(options: {
  accounts: readonly UsageAccount[]
  store: UsageStore
  input?: AccountUsageInput
  refreshQuotas?: () => Promise<QuotaRefreshResult[]>
  now?: number
}) {
  const input = validateInput(options.input ?? {})
  let refreshResults: QuotaRefreshResult[] = []
  let refreshFailed = false
  if (input.refresh && options.refreshQuotas) {
    try {
      refreshResults = await options.refreshQuotas()
    } catch {
      // Never forward upstream exception text, which may contain credentials.
      refreshFailed = true
    }
  }
  const now = options.now ?? Date.now()
  const from = now - input.days * 86_400_000
  const [usageRows, quotas] = await Promise.all([options.store.byAccount(from, now), options.store.latestQuota()])
  const usages = new Map(usageRows.map((row) => [row.accountID, row]))
  const refreshed = new Map(refreshResults.map((row) => [row.accountID, row.ok]))

  const accounts = options.accounts.map((account) => {
    const providerID = account.providerID ?? `cpa-${account.slug}`
    const modelIDs = [...new Set(account.models)].toSorted()
    const qualifiedModelIDs = modelIDs.map((model) => `${providerID}/${model}`)
    const enabled = !account.disabled && account.providerEnabled !== false
    const usage = usages.get(account.id)
    const snapshots = quotaRows(quotas, account.id, input.model).map((row) => {
      const validTimestamp = Number.isFinite(row.ts) && row.ts > 0 && row.ts <= now
      const ageMs = validTimestamp ? now - row.ts : null
      return {
        model: row.model,
        observedAt: validTimestamp ? new Date(row.ts).toISOString() : null,
        ageSeconds: ageMs === null ? null : Math.floor(ageMs / 1000),
        stale: ageMs === null || ageMs > MAX_QUOTA_AGE_MS,
        windows: row.windows.map((window) => {
          const usedPercent = quotaPercent(window.usedPercent) ?? null
          const validReset =
            typeof window.resetsAt === "number" &&
            Number.isFinite(window.resetsAt) &&
            !Number.isNaN(new Date(window.resetsAt).getTime())
          return {
            name: window.name,
            usedPercent,
            remainingPercent: usedPercent === null ? null : 100 - usedPercent,
            resetsAt: validReset ? new Date(window.resetsAt!).toISOString() : null,
            resetDue: validReset && window.resetsAt! <= now,
          }
        }),
      }
    })
    const windows = snapshots.flatMap((snapshot) => snapshot.windows)
    const remaining = windows.map((window) => window.remainingPercent).filter((value) => value !== null)
    const headroom = remaining.length ? Math.min(...remaining) : null
    const refreshStatus = !input.refresh
      ? "not_requested"
      : !options.refreshQuotas
        ? "unavailable"
        : refreshFailed || refreshed.get(account.id) === false
          ? "failed"
          : refreshed.get(account.id) === true
            ? "updated"
            : "not_refreshed"
    const reasons: string[] = []
    if (!enabled) reasons.push("provider_disabled")
    if (modelIDs.length === 0) reasons.push("no_models")
    if (input.model && !modelIDs.includes(input.model)) reasons.push("model_unavailable")
    if (refreshStatus === "failed") reasons.push("quota_refresh_failed")
    if (refreshStatus === "not_refreshed") reasons.push("quota_not_refreshed")
    if (!snapshots.length || !windows.length) reasons.push("quota_unknown")
    if (windows.some((window) => window.usedPercent === null)) reasons.push("quota_incomplete")
    if (snapshots.some((snapshot) => snapshot.stale)) reasons.push("quota_stale")
    if (windows.some((window) => window.resetDue)) reasons.push("quota_reset_due")
    if (headroom === 0) reasons.push("quota_exhausted")
    return {
      accountID: account.id,
      name: account.slug,
      planType: account.planType,
      providerID,
      enabled,
      modelIDs,
      qualifiedModelIDs,
      selectedModelID: input.model && modelIDs.includes(input.model) ? `${providerID}/${input.model}` : null,
      usage: {
        requests: finiteCount(usage?.requests),
        failedRequests: finiteCount(usage?.failed),
        inputTokens: finiteCount(usage?.inputTokens),
        outputTokens: finiteCount(usage?.outputTokens),
        cachedTokens: finiteCount(usage?.cachedTokens),
        reasoningTokens: finiteCount(usage?.reasoningTokens),
        totalTokens: finiteCount(usage?.totalTokens),
        estimatedCostUsd: usage && usage.costKnown > 0 ? finiteCount(usage.costUsd) : null,
      },
      quota: { refreshStatus, snapshots, minimumRemainingPercent: headroom },
      eligible: reasons.length === 0,
      reasons,
    }
  })
  const ranked = accounts
    .filter((account) => account.eligible)
    .toSorted(
      (a, b) =>
        (b.quota.minimumRemainingPercent ?? 0) - (a.quota.minimumRemainingPercent ?? 0) ||
        a.usage.requests - b.usage.requests ||
        a.accountID.localeCompare(b.accountID),
    )
  const best = ranked[0]
  return {
    generatedAt: new Date(now).toISOString(),
    usagePeriod: { from: new Date(from).toISOString(), to: new Date(now).toISOString(), days: input.days },
    requestedModel: input.model ?? null,
    maxQuotaAgeSeconds: MAX_QUOTA_AGE_MS / 1000,
    accounts,
    recommendation: best
      ? {
          accountID: best.accountID,
          providerID: best.providerID,
          modelID: best.selectedModelID,
          qualifiedModelIDs: best.qualifiedModelIDs,
          reason: "Most remaining quota across relevant windows, then fewest recorded requests, then account ID.",
        }
      : null,
    notes: [
      "Usage includes only requests recorded by this plugin in the stated reporting period; token counts are not quota limits.",
      "Quota is a snapshot, not a reservation. Unknown, stale, incomplete and reset-due readings are not allocation advice.",
      "Without a model filter, allocation advice uses account-wide quotas only. Model availability may come from a cached or fallback catalog.",
      "This tool does not spawn a subagent or change providers. Model selection depends on the delegation tool's capabilities.",
    ],
  }
}
