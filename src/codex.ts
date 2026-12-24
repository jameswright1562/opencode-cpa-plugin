import { jsonNumber, jsonObject } from "./json"
import type { AccountRecord } from "./accounts"
import type { QuotaSnapshot } from "./store"

export const UPSTREAM_BASE = "https://chatgpt.com/backend-api/codex"
export const RESPONSES_BASE = "https://api.openai.com/v1"
export const WHAM_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"
export const WHAM_RESET_CREDITS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits"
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

function withoutOpenCodeControls(payload: Record<string, unknown>) {
  const next = { ...payload }
  for (const key of Object.keys(next)) {
    if (/^opencode/i.test(key)) delete next[key]
  }
  return next
}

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
  const next = withoutOpenCodeControls(payload)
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
  const next = withoutOpenCodeControls(payload)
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

function whamWindow(name: string, value: unknown) {
  const window = jsonObject(value)
  if (!window) return undefined
  const resetAt = jsonNumber(window.reset_at)
  return {
    name,
    usedPercent: jsonNumber(window.used_percent),
    resetsAt: resetAt ? resetAt * 1000 : undefined,
  }
}

let whamStatusNote: ((status: number, email: string) => void) | undefined

/** Records wham/usage HTTP status only. The response body and token stay out of the note. */
export function setWhamStatusNote(note?: (status: number, email: string) => void) {
  whamStatusNote = note
}

type ResetCredit = NonNullable<QuotaSnapshot["resetCredits"]>[number]

/**
 * Only `status === "available"` records count. `expires_at: null` is an explicit no-expiry; a missing or
 * unparseable value leaves the expiry unknown and the record out, so nothing invents a countdown.
 * Soonest expiry first, no-expiry last.
 */
export function parseResetCredits(payload: unknown): ResetCredit[] {
  const raw = jsonObject(payload)?.credits
  if (!Array.isArray(raw)) return []
  const credits: ResetCredit[] = []
  for (const item of raw) {
    const record = jsonObject(item)
    if (!record || record.status !== "available") continue
    const title = typeof record.title === "string" && record.title.trim() ? record.title.trim().slice(0, 80) : undefined
    if (record.expires_at === null) credits.push({ title, noExpiry: true })
    else if (typeof record.expires_at === "string" && Number.isFinite(Date.parse(record.expires_at)))
      credits.push({ title, expiresAt: Date.parse(record.expires_at) })
  }
  return credits.toSorted((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity))
}

async function fetchResetCredits(account: AccountRecord, token: string): Promise<ResetCredit[] | undefined> {
  try {
    const res = await fetch(WHAM_RESET_CREDITS_URL, {
      headers: upstreamHeaders(account, token),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return undefined
    return parseResetCredits(await res.json())
  } catch {
    return undefined
  }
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
  const data = jsonObject(await res.json())
  const limit = jsonObject(data?.rate_limit)
  const windows = [
    whamWindow("primary", limit?.primary_window),
    whamWindow("secondary", limit?.secondary_window),
  ].filter((item) => item !== undefined)
  const availability: Record<string, { available: boolean; availableAt?: string }> = {}
  for (const [model, value] of Object.entries(jsonObject(data?.model_usage) ?? {})) {
    const info = jsonObject(value)
    if (!info) continue
    availability[model] = {
      available: info.available !== false,
      availableAt: typeof info.available_at === "string" ? info.available_at : undefined,
    }
  }
  const planType = typeof data?.plan_type === "string" ? data.plan_type : undefined
  // Banked rate-limit resets the account can still redeem; absent when the field is missing or malformed.
  const resetCount = jsonNumber(jsonObject(data?.rate_limit_reset_credits)?.available_count)
  const availableResets =
    resetCount !== undefined && Number.isInteger(resetCount) && resetCount >= 0 ? resetCount : undefined
  // Expiry per banked reset is a separate, best-effort call; the count above stays when it fails.
  const resetCredits = availableResets ? await fetchResetCredits(account, token) : undefined
  const snapshot = { ts: Date.now(), planType, availableResets, resetCredits, windows }
  if (!windows.some((item) => item.usedPercent !== undefined || item.resetsAt !== undefined)) return undefined
  return {
    snapshot,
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

/**
 * Codex backend SSE event `codex.rate_limits`. primary is the 5-hour window,
 * secondary is the weekly window. Sign in with ChatGPT replies do not send this event.
 */
export function quotaFromRateLimitEvent(event: Record<string, unknown>, ts = Date.now()): QuotaSnapshot | undefined {
  const limits = jsonObject(event.rate_limits ?? event.rateLimit)
  const subscription = event.type === "response.subscription_usage" ? jsonObject(event.subscription) : undefined
  if (event.type !== "codex.rate_limits" && !subscription) return undefined
  const window = (name: "primary" | "secondary") => {
    const item = jsonObject(
      subscription ? (name === "primary" ? subscription.window : subscription.weekly) : limits?.[name],
    )
    if (!item) return undefined
    const used = item.used_percent ?? item.usedPercent
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) return undefined
    const reset = item.reset_at ?? item.resetAt ?? item.resets_at ?? item.resetsAt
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
  const plan = event.plan_type ?? event.planType ?? limits?.plan_type ?? subscription?.tier
  return { ts, planType: typeof plan === "string" ? plan : undefined, windows }
}
