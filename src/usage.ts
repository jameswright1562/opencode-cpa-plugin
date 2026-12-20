import { quotaFromRateLimitEvent } from "./codex"
import { jsonNumber, jsonObject } from "./json"
import type { QuotaSnapshot } from "./store"

export type Observed = {
  model?: string
  responseModel?: string
  reasoningEffort?: string
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cachedTokens?: number
  totalTokens?: number
  ttftMs?: number
  latencyMs?: number
  status: number
  failed: boolean
  quota?: QuotaSnapshot
}

export function readUsage(value: unknown) {
  const usage = jsonObject(value)
  return {
    inputTokens: jsonNumber(usage?.input_tokens),
    outputTokens: jsonNumber(usage?.output_tokens),
    totalTokens: jsonNumber(usage?.total_tokens),
    cachedTokens: jsonNumber(jsonObject(usage?.input_tokens_details)?.cached_tokens),
    reasoningTokens: jsonNumber(jsonObject(usage?.output_tokens_details)?.reasoning_tokens),
  }
}

function applyUsage(obs: Observed, value: unknown) {
  const parsed = readUsage(value)
  const usage = jsonObject(value)
  const input = parsed.inputTokens ?? jsonNumber(usage?.prompt_tokens)
  const output = parsed.outputTokens ?? jsonNumber(usage?.completion_tokens)
  const total = parsed.totalTokens ?? (input !== undefined && output !== undefined ? input + output : undefined)
  if (input === undefined && output === undefined && total === undefined) return
  obs.inputTokens = input
  obs.outputTokens = output
  obs.totalTokens = total
  obs.cachedTokens = parsed.cachedTokens
  obs.reasoningTokens = parsed.reasoningTokens
}

/**
 * Tee an upstream Responses SSE body: bytes pass through untouched while we
 * scan for TTFT and the terminal usage event. Never throws into the stream.
 */
export function observeStream(
  body: ReadableStream<Uint8Array>,
  status: number,
  startedAt: number,
): { stream: ReadableStream<Uint8Array>; done: Promise<Observed> } {
  const obs: Observed = { status, failed: status >= 400 }
  let buffer = ""
  let settled = false
  let terminal = false
  const { promise: done, resolve } = Promise.withResolvers<Observed>()
  const finish = () => {
    if (settled) return
    settled = true
    obs.latencyMs = Date.now() - startedAt
    resolve(obs)
  }
  const handleLine = (line: string) => {
    if (!line.startsWith("data:")) return
    const data = line.slice(5).trim()
    if (!data || data === "[DONE]") return
    try {
      const event = jsonObject(JSON.parse(data))
      if (!event) return
      const response = jsonObject(event.response)
      if (event.type === "response.completed" || event.type === "response.incomplete") {
        terminal = true
        if (typeof response?.model === "string" && response.model) obs.responseModel = response.model
        applyUsage(obs, response?.usage ?? event.usage)
      }
      const quota = quotaFromRateLimitEvent(event)
      if (quota) obs.quota = quota
      if (event.type === "response.failed" || event.type === "error") obs.failed = true
    } catch {
      // Partial JSON across chunks is handled by buffering; ignore the rest.
    }
  }
  const decoder = new TextDecoder()
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (obs.ttftMs === undefined) obs.ttftMs = Date.now() - startedAt
      buffer += decoder.decode(chunk, { stream: true })
      let idx: number
      while ((idx = buffer.indexOf("\n")) >= 0) {
        handleLine(buffer.slice(0, idx))
        buffer = buffer.slice(idx + 1)
      }
      controller.enqueue(chunk)
    },
    flush() {
      buffer += decoder.decode()
      if (buffer) handleLine(buffer)
      finish()
    },
  })
  // flush only runs on a clean EOF. Keep pipe cancellation and error propagation intact.
  void body.pipeTo(writable).catch(() => {
    if (settled) return
    // The client can close as soon as it receives response.completed, before EOF.
    if (!terminal) obs.failed = true
    finish()
  })
  return { stream: readable, done }
}
