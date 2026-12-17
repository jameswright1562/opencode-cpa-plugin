import { quotaFromRateLimitEvent } from "./codex"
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

type UsageShape = {
  input_tokens?: number
  output_tokens?: number
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
  output_tokens_details?: { reasoning_tokens?: number }
}

function applyUsage(obs: Observed, usage: UsageShape | undefined) {
  if (!usage) return
  const input = usage.input_tokens ?? usage.prompt_tokens
  const output = usage.output_tokens ?? usage.completion_tokens
  const total = usage.total_tokens ?? (input !== undefined && output !== undefined ? input + output : undefined)
  if (input === undefined && output === undefined && total === undefined) return
  obs.inputTokens = input
  obs.outputTokens = output
  obs.totalTokens = total
  obs.cachedTokens = usage.input_tokens_details?.cached_tokens
  obs.reasoningTokens = usage.output_tokens_details?.reasoning_tokens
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
  let resolveDone: (obs: Observed) => void = () => undefined
  const done = new Promise<Observed>((resolve) => {
    resolveDone = resolve
  })
  const finish = () => {
    if (settled) return
    settled = true
    obs.latencyMs = Date.now() - startedAt
    resolveDone(obs)
  }
  const handleLine = (line: string) => {
    if (!line.startsWith("data:")) return
    const data = line.slice(5).trim()
    if (!data || data === "[DONE]") return
    try {
      const event = JSON.parse(data) as Record<string, any>
      const usage = (event.response?.usage ?? event.usage) as UsageShape | undefined
      if (event.type === "response.completed" || event.type === "response.incomplete") {
        if (event.response?.model) obs.responseModel = event.response.model
        applyUsage(obs, usage)
      }
      const quota = quotaFromRateLimitEvent(event)
      if (quota) obs.quota = quota
      if (event.type === "response.failed" || event.type === "error") obs.failed = true
    } catch {
      // Partial JSON across chunks is handled by buffering; ignore the rest.
    }
  }
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (obs.ttftMs === undefined) obs.ttftMs = Date.now() - startedAt
        buffer += new TextDecoder().decode(chunk, { stream: true })
        let idx: number
        while ((idx = buffer.indexOf("\n")) >= 0) {
          handleLine(buffer.slice(0, idx))
          buffer = buffer.slice(idx + 1)
        }
        controller.enqueue(chunk)
      },
      flush() {
        if (buffer) handleLine(buffer)
        if (!obs.failed && obs.totalTokens === undefined && status >= 400) obs.failed = true
        finish()
      },
    }),
  )
  return { stream, done }
}
