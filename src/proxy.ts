import { refreshAccount, RefreshRejected, type AccountRecord } from "./accounts"
import {
  prepareCodexBody,
  prepareSiwcBody,
  quotaFromHeaders,
  RESPONSES_BASE,
  siwcHeaders,
  UPSTREAM_BASE,
  upstreamHeaders,
} from "./codex"
import type { Store, UsageEvent } from "./store"
import { observeStream, readUsage } from "./usage"
import { jsonObject } from "./json"

export type ProxyDeps = {
  getAccount(slug: string): AccountRecord | undefined
  getPolicy?(account: AccountRecord): Promise<{ enabled: boolean; models: string[] }>
  store: Store
  localToken: string
  upstreamBase?: string
  responsesBase?: string
  onUsage?: (account: AccountRecord, event: UsageEvent) => void
  onQuota?: (account: AccountRecord) => void
  log?: {
    error(message: string, secrets?: readonly string[]): void
  }
}

function openAIError(status: number, message: string, code?: string) {
  return Response.json(
    { error: { message, type: "invalid_request_error", param: null, code: code ?? null } },
    { status },
  )
}

export function createProxyHandler(deps: ProxyDeps) {
  const upstreamBase = deps.upstreamBase ?? UPSTREAM_BASE
  const responsesBase = deps.responsesBase ?? RESPONSES_BASE

  async function record(account: AccountRecord, partial: Partial<UsageEvent>, status: number, startedAt: number) {
    const event: UsageEvent = {
      ts: Date.now(),
      accountID: account.id,
      email: account.email,
      model: partial.model ?? "unknown",
      responseModel: partial.responseModel,
      reasoningEffort: partial.reasoningEffort,
      inputTokens: partial.inputTokens,
      outputTokens: partial.outputTokens,
      reasoningTokens: partial.reasoningTokens,
      cachedTokens: partial.cachedTokens,
      totalTokens: partial.totalTokens,
      latencyMs: partial.latencyMs ?? Date.now() - startedAt,
      ttftMs: partial.ttftMs,
      statusCode: status,
      failed: partial.failed ?? status >= 400,
      stream: partial.stream ?? false,
      sessionID: partial.sessionID,
    }
    const inserted = await deps.store.insertEvent(event).catch(() => event)
    deps.onUsage?.(account, inserted)
  }

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (url.pathname === "/health") {
      return Response.json({
        plugin: "cpa",
        pid: process.pid,
        authenticated: req.headers.get("authorization") === `Bearer ${deps.localToken}`,
      })
    }
    const match = url.pathname.match(/^\/v1\/acct\/([^/]+)(\/.*)$/)
    const encodedSlug = match?.[1]
    const subpath = match?.[2]
    if (!encodedSlug || !subpath) return openAIError(404, `unknown path ${url.pathname}`)
    const slug = decodeURIComponent(encodedSlug)
    const account = deps.getAccount(slug)
    if (!account) return openAIError(404, `unknown CPA account: ${slug}`, "account_not_found")
    if (account.disabled)
      return openAIError(401, `CPA account ${account.email} is disabled: ${account.disabled}`, "account_disabled")
    if (req.headers.get("authorization") !== `Bearer ${deps.localToken}`) {
      return openAIError(401, "invalid local token", "invalid_api_key")
    }
    const policy = await deps.getPolicy?.(account)
    if (policy && !policy.enabled) return openAIError(403, "This CPA provider is disabled", "provider_disabled")

    if (subpath === "/models" && req.method === "GET") {
      return Response.json({
        object: "list",
        data: account.models
          .filter((id) => !policy?.models.length || policy.models.includes(id))
          .map((id) => ({ id, object: "model", owned_by: "cpa" })),
      })
    }
    if (subpath !== "/responses" && subpath !== "/responses/compact") {
      return openAIError(404, `unsupported upstream path ${subpath}`)
    }
    if (req.method !== "POST") return openAIError(405, "method not allowed")

    const startedAt = Date.now()
    const sessionID =
      req.headers.get("session-id") ??
      req.headers.get("x-session-id") ??
      req.headers.get("x-opencode-session") ??
      undefined
    const parsed = jsonObject(await req.json().catch(() => undefined))
    if (!parsed) return openAIError(400, "request body must be a JSON object")
    let payload = parsed
    const model = typeof payload.model === "string" ? payload.model : undefined
    if (!model) return openAIError(400, "missing model")
    if (policy?.models.length && !policy.models.includes(model))
      return openAIError(403, "This model is disabled in CPA provider settings", "model_disabled")
    if (account.models.length > 0 && !account.models.includes(model)) {
      await record(account, { model, stream: payload.stream === true, sessionID }, 404, startedAt)
      return openAIError(404, `model ${model} is not available on account ${account.email}`, "model_not_available")
    }
    const compact = subpath === "/responses/compact"
    // Codex rejects stored responses. Both routes keep one cache key for the whole session.
    const siwc = account.source === "siwc"
    payload = siwc ? prepareSiwcBody(payload, sessionID) : prepareCodexBody(payload, sessionID)
    // `/responses/compact` is a JSON endpoint, not a streaming generation route.
    if (compact) delete payload.stream
    const cacheID = typeof payload.prompt_cache_key === "string" ? payload.prompt_cache_key : undefined
    const bodyText = JSON.stringify(payload)
    const effort = jsonObject(payload.reasoning)?.effort
    const reasoningEffort = typeof effort === "string" ? effort : undefined
    const isStream = payload.stream === true

    const forward = async (token: string) =>
      fetch(`${siwc ? responsesBase : upstreamBase}${subpath}`, {
        method: "POST",
        headers: siwc ? siwcHeaders(token, cacheID) : upstreamHeaders(account, token, cacheID),
        body: bodyText,
        signal: req.signal,
      })

    const refreshFailure = async (err: unknown) => {
      if (account.removed) return openAIError(404, "CPA account removed", "account_not_found")
      if (!(err instanceof RefreshRejected)) {
        await record(account, { model, stream: isStream, sessionID, reasoningEffort }, 503, startedAt)
        return openAIError(503, "CPA token refresh unavailable. Try again.", "refresh_unavailable")
      }
      account.disabled = err.message
      account.disabledByAuth = true
      await record(account, { model, stream: isStream, sessionID, reasoningEffort }, 401, startedAt)
      return openAIError(401, `CPA account ${account.email} authentication failed`, "authentication_failed")
    }
    let token: string
    try {
      token = await refreshAccount(account)
    } catch (err) {
      return refreshFailure(err)
    }

    let upstream: Response
    try {
      upstream = await forward(token)
      if (upstream.status === 401) {
        await upstream.body?.cancel().catch(() => undefined)
        try {
          token = await refreshAccount(account, true)
        } catch (err) {
          return refreshFailure(err)
        }
        upstream = await forward(token)
      }
    } catch (err) {
      deps.log?.error(`Proxy upstream failed for ${account.email} ${subpath}: request failed`, [
        account.accessToken,
        account.refreshToken,
        deps.localToken,
      ])
      await record(
        account,
        { model, stream: isStream, sessionID, reasoningEffort },
        req.signal.aborted ? 499 : 502,
        startedAt,
      )
      throw err
    }
    if (upstream.status >= 400)
      deps.log?.error(`Proxy upstream failed for ${account.email} ${subpath}: HTTP ${upstream.status}`, [
        account.accessToken,
        account.refreshToken,
        deps.localToken,
      ])

    const quota = quotaFromHeaders(upstream.headers)
    if (quota) {
      await deps.store.saveQuota(account.id, undefined, quota).catch(() => undefined)
      deps.onQuota?.(account)
    }

    if (upstream.body && isStream) {
      const { stream, done } = observeStream(upstream.body, upstream.status, startedAt)
      void done.then(async (obs) => {
        if (obs.quota) {
          await deps.store.saveQuota(account.id, undefined, obs.quota).catch(() => undefined)
          deps.onQuota?.(account)
        }
        await record(
          account,
          {
            model,
            responseModel: obs.responseModel,
            reasoningEffort,
            inputTokens: obs.inputTokens,
            outputTokens: obs.outputTokens,
            reasoningTokens: obs.reasoningTokens,
            cachedTokens: obs.cachedTokens,
            totalTokens: obs.totalTokens,
            ttftMs: obs.ttftMs,
            latencyMs: obs.latencyMs,
            failed: obs.failed,
            stream: true,
            sessionID,
          },
          upstream.status,
          startedAt,
        )
      })
      return new Response(stream, {
        status: upstream.status,
        headers: { "content-type": upstream.headers.get("content-type") ?? "text/event-stream" },
      })
    }

    const text = upstream.body ? await upstream.text().catch(() => "") : ""
    let usage: unknown
    try {
      usage = jsonObject(JSON.parse(text))?.usage
    } catch {
      // The upstream error body may be plain text.
    }
    await record(
      account,
      {
        model,
        reasoningEffort,
        ...readUsage(usage),
        failed: upstream.status >= 400,
        stream: false,
        sessionID,
      },
      upstream.status,
      startedAt,
    )
    return new Response(text, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    })
  }
}
