import type { AccountRecord } from "./accounts"
import type { QuotaSnapshot } from "./store"

export const UPSTREAM_BASE = "https://chatgpt.com/backend-api/codex"
export const WHAM_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"
const CLIENT_VERSION = "1.0.0"

export function upstreamHeaders(account: AccountRecord, token: string, sessionID?: string) {
  return {
    Authorization: `Bearer ${token}`,
    "ChatGPT-Account-Id": account.accountID,
    "Content-Type": "application/json",
    "User-Agent": "opencode-cpa-plugin",
    ...(sessionID ? { "session-id": sessionID, "thread-id": sessionID, "x-client-request-id": sessionID } : {}),
  }
}

export type DiscoveredModel = {
  id: string
  contextWindow?: number
  efforts: string[]
}

type RemoteModel = {
  slug: string
  visibility?: string
  supported_in_api?: boolean
  context_window?: number
  supported_reasoning_levels?: { effort: string }[]
}

/**
 * Per-account catalog from the Codex backend (api.openai.com/v1/models 403s
 * for legacy Codex tokens — verified in the Phase 0 spike). Same visibility
 * filter as OpenCode's built-in ChatGPT provider.
 */
export async function discoverModels(account: AccountRecord, token: string): Promise<DiscoveredModel[]> {
  const res = await fetch(`${UPSTREAM_BASE}/models?client_version=${CLIENT_VERSION}`, {
    signal: AbortSignal.timeout(15_000),
    headers: upstreamHeaders(account, token),
  })
  if (!res.ok) return []
  const data = (await res.json()) as { models?: RemoteModel[] }
  return (data.models ?? [])
    .filter((model) => model.visibility === "list" && model.supported_in_api)
    .map((model) => ({
      id: model.slug,
      contextWindow: model.context_window,
      efforts: (model.supported_reasoning_levels ?? []).map((level) => level.effort),
    }))
}

type WhamWindow = { used_percent?: number; reset_at?: number }

/** GET /wham/usage -> quota snapshot + per-model availability (shape verified in spike). */
export async function fetchWhamUsage(
  account: AccountRecord,
  token: string,
): Promise<
  { snapshot: QuotaSnapshot; availability: Record<string, { available: boolean; availableAt?: string }> } | undefined
> {
  const res = await fetch(WHAM_USAGE_URL, {
    headers: upstreamHeaders(account, token),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) return undefined
  const data = (await res.json()) as Record<string, any>
  const limit = data.rate_limit ?? {}
  const window = (name: string, w: WhamWindow | undefined) =>
    w ? { name, usedPercent: w.used_percent, resetsAt: w.reset_at ? w.reset_at * 1000 : undefined } : undefined
  const windows = [window("primary", limit.primary_window), window("secondary", limit.secondary_window)].filter(
    (w): w is NonNullable<typeof w> => w !== undefined,
  )
  const availability: Record<string, { available: boolean; availableAt?: string }> = {}
  for (const [model, info] of Object.entries((data.model_usage ?? {}) as Record<string, any>)) {
    availability[model] = { available: info.available !== false, availableAt: info.available_at }
  }
  return {
    snapshot: { ts: Date.now(), planType: data.plan_type, windows },
    availability,
  }
}

/** Normalize x-codex-* response headers into a quota snapshot (defensive: keep raw pairs). */
export function quotaFromHeaders(headers: Headers, ts = Date.now()): QuotaSnapshot | undefined {
  const raw: Record<string, string> = {}
  headers.forEach((value, key) => {
    if (key.toLowerCase().startsWith("x-codex-")) raw[key.toLowerCase()] = value
  })
  if (Object.keys(raw).length === 0) return undefined
  const num = (key: string) => (raw[key] ? Number(raw[key]) : undefined)
  return {
    ts,
    planType: raw["x-codex-plan-type"],
    windows: [
      {
        name: "primary",
        usedPercent: num("x-codex-primary-used-percent"),
        resetsAt: num("x-codex-primary-reset-at"),
      },
      {
        name: "secondary",
        usedPercent: num("x-codex-secondary-used-percent"),
        resetsAt: num("x-codex-secondary-reset-at"),
      },
    ],
  }
}
