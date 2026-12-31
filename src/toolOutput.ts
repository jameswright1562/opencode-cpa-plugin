import type { UsageEvent } from "./store"

/** Agent tool inputs are clamped, so a large or odd value cannot flood the agent's context. */
export const DAYS_INPUT = {
  type: "integer",
  minimum: 1,
  maximum: 365,
  description: "Days to include, counting today. Defaults to 7.",
} as const

export const EVENT_LIMIT_INPUT = {
  type: "integer",
  minimum: 1,
  maximum: 100,
  description: "Events to return, newest first. Defaults to 20.",
} as const

export function wholeNumber(value: unknown, range: { min: number; max: number; fallback: number }) {
  if (typeof value !== "number" || !Number.isFinite(value)) return range.fallback
  return Math.min(range.max, Math.max(range.min, Math.round(value)))
}

export const readDays = (value: unknown) => wholeNumber(value, { min: 1, max: 365, fallback: 7 })
export const readEventLimit = (value: unknown) => wholeNumber(value, { min: 1, max: 100, fallback: 20 })

/**
 * The parts of a request event an agent needs. Email, session ID, stream flag and totals it can add up itself are
 * left out, and `failed` only appears on failures. Dashboards still get full events over RPC.
 */
export function agentEvent(event: UsageEvent) {
  return {
    ts: event.ts,
    accountID: event.accountID,
    model: event.model,
    responseModel: event.responseModel === event.model ? undefined : event.responseModel,
    reasoningEffort: event.reasoningEffort,
    statusCode: event.statusCode,
    failed: event.failed || undefined,
    inputTokens: event.inputTokens,
    cachedTokens: event.cachedTokens,
    outputTokens: event.outputTokens,
    reasoningTokens: event.reasoningTokens,
    latencyMs: event.latencyMs,
    ttftMs: event.ttftMs,
  }
}
