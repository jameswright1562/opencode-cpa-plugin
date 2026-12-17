import type { AccountRecord } from "./accounts"
import type { QuotaSnapshot } from "./store"

export const UPSTREAM_BASE = "https://chatgpt.com/backend-api/codex"
export const RESPONSES_BASE = "https://api.openai.com/v1"
export const WHAM_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"
const CLIENT_VERSION = "1.0.0"
const CODEX_DROP = [
  "generate",
  "max_completion_tokens",
  "max_tokens",
  "previous_response_id",
  "prompt_cache_options",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_p",
  "truncation",
  "user",
] as const
const SIWC_DROP = [
  "background",
  "conversation",
  "max_output_tokens",
  "max_tool_calls",
  "metadata",
  "moderation",
  "multi_agent",
  "previous_response_id",
  "prompt",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
] as const

export function upstreamHeaders(account: AccountRecord, token: string, sessionID?: string) {
  return {
    Authorization: `Bearer ${token}`,
    "ChatGPT-Account-Id": account.accountID,
    "Content-Type": "application/json",
    "User-Agent": "opencode-cpa-plugin",
    ...(sessionID ? { "session-id": sessionID, "thread-id": sessionID, "x-client-request-id": sessionID } : {}),
  }
}

export function siwcHeaders(token: string, sessionID?: string) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    Connection: "Keep-Alive",
    ...(sessionID ? { session_id: sessionID, "x-client-request-id": sessionID } : {}),
  }
}

/**
 * Codex caches by `prompt_cache_key` plus `Session-Id`. The OpenCode session id
 * wins over a body key so a per-request key cannot miss the prefix every turn.
 */
export function codexCacheKey(payload: Record<string, unknown>, sessionID?: string) {
  const session = sessionID?.trim()
  if (session) return session
  const key = payload.prompt_cache_key
  return typeof key === "string" && key.trim() ? key.trim() : undefined
}

/** Shape a ChatGPT Codex request so the next turn can reuse the same prefix. */
export function prepareCodexBody(payload: Record<string, unknown>, sessionID?: string) {
  const next: Record<string, unknown> = { ...payload }
  if (next.max_output_tokens == null) {
    const fallback = next.max_completion_tokens ?? next.max_tokens
    if (typeof fallback === "number") next.max_output_tokens = fallback
  }
  for (const key of CODEX_DROP) delete next[key]
  if (Array.isArray(next.input)) next.input = next.input.map(developerRole)
  const cacheKey = codexCacheKey(payload, sessionID)
  if (cacheKey) next.prompt_cache_key = cacheKey
  next.store = false
  next.stream = true
  return next
}

function developerRole(item: unknown) {
  if (!item || typeof item !== "object") return item
  const record = item as { role?: unknown; message?: { role?: unknown } }
  if (record.role === "system") return { ...record, role: "developer" }
  if (record.message && record.message.role === "system")
    return { ...record, message: { ...record.message, role: "developer" } }
  return item
}

/** Shape a Responses request for ChatGPT plan usage. */
export function prepareSiwcBody(payload: Record<string, unknown>, sessionID?: string) {
  const next: Record<string, unknown> = { ...payload }
  for (const key of SIWC_DROP) delete next[key]
  if (Array.isArray(next.input)) {
    const kept: unknown[] = []
    const system: string[] = []
    for (const item of next.input) {
      const role = messageRole(item)
      if (role === "system") system.push(contentText(messageContent(item)))
      else kept.push(item)
    }
    next.input = kept
    if (system.some(Boolean) && typeof next.instructions !== "string")
      next.instructions = system.filter(Boolean).join("\n\n")
  }
  const cacheKey = codexCacheKey(payload, sessionID)
  if (cacheKey) next.prompt_cache_key = cacheKey
  next.store = false
  next.stream = true
  return next
}

function messageRole(item: unknown) {
  if (!item || typeof item !== "object") return undefined
  const record = item as { role?: unknown; message?: { role?: unknown } }
  return typeof record.role === "string" ? record.role : record.message?.role
}

function messageContent(item: unknown) {
  if (!item || typeof item !== "object") return undefined
  const record = item as { content?: unknown; message?: { content?: unknown } }
  return record.content ?? record.message?.content
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      if (typeof part === "string") return part
      if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string")
        return (part as { text: string }).text
      return ""
    })
    .filter(Boolean)
    .join("\n")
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
  if (account.source === "siwc") return discoverPlanModels(token)
  const res = await fetch(`${UPSTREAM_BASE}/models?client_version=${CLIENT_VERSION}`, {
    signal: AbortSignal.timeout(15_000),
    headers: upstreamHeaders(account, token),
  })
  if (!res.ok) return []
  const data = (await res.json()) as { models?: RemoteModel[] }
  return listed(data.models, true)
}

async function discoverPlanModels(token: string): Promise<DiscoveredModel[]> {
  const res = await fetch(`${RESPONSES_BASE}/models`, {
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  })
  if (!res.ok) return []
  const data = (await res.json()) as { models?: RemoteModel[] }
  return listed(data.models, false)
}

function listed(models: RemoteModel[] | undefined, requireApi: boolean): DiscoveredModel[] {
  return (models ?? [])
    .filter((model) => model.visibility === "list" && !!model.slug && (!requireApi || model.supported_in_api))
    .map((model) => ({
      id: model.slug,
      contextWindow: model.context_window,
      efforts: (model.supported_reasoning_levels ?? []).map((level) => level.effort),
    }))
}

type WhamWindow = { used_percent?: number; reset_at?: number }

let whamStatusNote: ((status: number, email: string) => void) | undefined

/** Records wham/usage HTTP status only. The response body and token stay out of the note. */
export function setWhamStatusNote(note?: (status: number, email: string) => void) {
  whamStatusNote = note
}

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
  try {
    whamStatusNote?.(res.status, account.email)
  } catch {
    // A log hook must not change the quota result.
  }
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
  const num = (key: string) => {
    const value = raw[key]
    if (value === undefined || value === "") return undefined
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  const window = (name: string, usedKey: string, resetKey: string) => {
    const usedPercent = num(usedKey)
    const reset = num(resetKey)
    if (usedPercent === undefined && reset === undefined) return undefined
    return { name, usedPercent, resetsAt: reset !== undefined && reset < 1e12 ? reset * 1000 : reset }
  }
  const windows = [
    window("primary", "x-codex-primary-used-percent", "x-codex-primary-reset-at"),
    window("secondary", "x-codex-secondary-used-percent", "x-codex-secondary-reset-at"),
  ].filter((item): item is NonNullable<typeof item> => item !== undefined)
  if (!windows.length && !raw["x-codex-plan-type"]) return undefined
  return {
    ts,
    planType: raw["x-codex-plan-type"],
    windows,
  }
}

type RateWindow = { used_percent?: number; usedPercent?: number; reset_at?: number; resetAt?: number }

/**
 * Codex backend SSE event `codex.rate_limits`. primary is the 5-hour window,
 * secondary is the weekly window. Sign in with ChatGPT replies do not send this event.
 */
export function quotaFromRateLimitEvent(event: Record<string, any>, ts = Date.now()): QuotaSnapshot | undefined {
  if (event.type !== "codex.rate_limits") return undefined
  const limits = (event.rate_limits ?? event.rateLimit) as Record<string, RateWindow> | undefined
  if (!limits || typeof limits !== "object") return undefined
  const window = (name: "primary" | "secondary") => {
    const item = limits[name]
    if (!item || typeof item !== "object") return undefined
    const used = item.used_percent ?? item.usedPercent
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) return undefined
    const reset = item.reset_at ?? item.resetAt
    const resetsAt =
      typeof reset === "number" && Number.isFinite(reset) && reset > 0
        ? reset < 1e12
          ? reset * 1000
          : reset
        : undefined
    return { name, usedPercent: used, resetsAt }
  }
  const windows = [window("primary"), window("secondary")].filter(
    (item): item is NonNullable<typeof item> => item !== undefined,
  )
  if (!windows.length) return undefined
  const plan = event.plan_type ?? event.planType ?? limits.plan_type
  return { ts, planType: typeof plan === "string" ? plan : undefined, windows }
}
