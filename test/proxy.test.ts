const request = (model: string) =>
  new Request("http://localhost/v1/acct/tester/responses", {
    method: "POST",
    headers: { authorization: "Bearer local-token", "content-type": "application/json" },
    body: JSON.stringify({ model }),
  })

import { expect, test } from "bun:test"
import { parseAccountFile } from "../src/accounts"
import { createProxyHandler } from "../src/proxy"
import { createStore, type StorageLike } from "../src/store"
import { observeStream } from "../src/usage"

function fakeStorage(): StorageLike {
  const map = new Map<string, unknown>()
  return {
    async get(key) {
      return map.get(key)
    },
    async set(key, value) {
      map.set(key, value)
    },
    async remove(key) {
      map.delete(key)
    },
    async scan({ prefix, after, limit = 1000 }) {
      const keys = [...map.keys()].filter((k) => k.startsWith(prefix) && (!after || k > after)).toSorted()
      const capped = Math.min(Math.max(Math.floor(limit), 1), 1000)
      const page = keys.slice(0, capped)
      return {
        entries: page.map((key) => ({ key, value: map.get(key) })),
        next: keys.length > capped ? page[page.length - 1] : undefined,
      }
    },
  }
}

function fixtureAccount() {
  const account = parseAccountFile("/tmp/fake.json", {
    access_token: "fake-access",
    refresh_token: "fake-refresh",
    account_id: "acct-123",
    email: "tester@example.com",
    plan_type: "plus",
    expired: "2099-01-01T00:00:00Z",
  })
  account.slug = "tester"
  account.models = ["gpt-test"]
  return account
}

test("provider policies block disabled accounts and restricted models before forwarding", async () => {
  const account = fixtureAccount()
  let enabled = false
  const handler = createProxyHandler({
    getAccount: () => account,
    getPolicy: async () => ({ enabled, models: ["allowed"] }),
    store: createStore(fakeStorage()),
    localToken: "local-token",
  })
  expect((await handler(request("gpt-test"))).status).toBe(403)
  enabled = true
  expect((await handler(request("gpt-test"))).status).toBe(403)
  const listed = await handler(
    new Request("http://localhost/v1/acct/tester/models", { headers: { authorization: "Bearer local-token" } }),
  )
  expect((await listed.json()).data).toEqual([])
  const health = await handler(
    new Request("http://localhost/health", { headers: { authorization: "Bearer local-token" } }),
  )
  expect((await health.json()).authenticated).toBe(true)
})

test("temporary refresh errors allow retries; a rejected grant disables the account", async () => {
  const account = fixtureAccount()
  account.expiresAt = 0
  const handler = createProxyHandler({
    getAccount: () => account,
    store: createStore(fakeStorage()),
    localToken: "local-token",
  })
  const original = globalThis.fetch
  const replies = [
    new Response(null, { status: 503 }),
    Response.json({}),
    Response.json({ error: "invalid_grant" }, { status: 400 }),
  ]
  globalThis.fetch = Object.assign(async () => replies.shift()!, { preconnect: original.preconnect })
  try {
    expect((await handler(request("gpt-test"))).status).toBe(503)
    expect(account.disabled).toBeUndefined()
    expect((await handler(request("gpt-test"))).status).toBe(503)
    expect(account.accessToken).toBe("fake-access")
    expect((await handler(request("gpt-test"))).status).toBe(401)
    expect(account.disabledByAuth).toBe(true)
    expect(replies).toHaveLength(0)
  } finally {
    globalThis.fetch = original
  }
})

test("a client that closes after response.completed still counts as a success", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode('data: {"type":"response.completed","response":{"usage":{"total_tokens":9}}}\n\n'),
      )
    },
  })
  const { stream, done } = observeStream(body, 200, Date.now())
  const reader = stream.getReader()
  await reader.read()
  await reader.cancel()
  expect(await done).toMatchObject({ failed: false, totalTokens: 9 })
})

test("SSE observation settles after a reader cancellation and a failed upstream", async () => {
  const cancelled = observeStream(new ReadableStream<Uint8Array>(), 200, Date.now())
  await cancelled.stream.cancel()
  expect((await cancelled.done).failed).toBe(true)
  const failed = observeStream(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("lost stream"))
      },
    }),
    200,
    Date.now(),
  )
  await expect(failed.stream.getReader().read()).rejects.toThrow("lost stream")
  expect((await failed.done).failed).toBe(true)
})

async function setup() {
  const store = createStore(fakeStorage(), { timeZone: "UTC" })
  await store.setPrice("gpt-test", { inputPer1M: 1, outputPer1M: 2, cacheReadPer1M: 0.1 })
  const account = fixtureAccount()
  let seenStoreFlag: unknown
  const upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as Record<string, unknown>
      seenStoreFlag = body.store
      if (body.model === "gpt-429") {
        return Response.json(
          { error: { type: "usage_limit_reached", message: "limit" } },
          { status: 429, headers: { "x-codex-primary-used-percent": "100" } },
        )
      }
      if (body.model === "gpt-quota") {
        return new Response(
          [
            `event: codex.rate_limits\ndata: ${JSON.stringify({
              type: "codex.rate_limits",
              plan_type: "plus",
              rate_limits: {
                primary: { used_percent: 42, reset_at: 1_900_000_000 },
                secondary: { used_percent: 7, reset_at: 1_900_100_000 },
              },
            })}\n\n`,
            `event: response.completed\ndata: ${JSON.stringify({
              type: "response.completed",
              response: { usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
            })}\n\n`,
          ].join(""),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      if (body.model === "gpt-subscription") {
        return new Response(
          [
            `event: response.subscription_usage\ndata: ${JSON.stringify({
              type: "response.subscription_usage",
              subscription: {
                tier: "plus",
                window: { resets_at: 1_900_000_000, used_percent: 35 },
                weekly: { resets_at: 1_900_100_000, used_percent: 18 },
              },
            })}\n\n`,
            `event: response.completed\ndata: ${JSON.stringify({
              type: "response.completed",
              response: { usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
            })}\n\n`,
          ].join(""),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      const events = [
        `event: response.created\ndata: ${JSON.stringify({ type: "response.created" })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            model: "gpt-test-2026",
            usage: {
              input_tokens: 100,
              output_tokens: 20,
              total_tokens: 120,
              input_tokens_details: { cached_tokens: 40 },
              output_tokens_details: { reasoning_tokens: 5 },
            },
          },
        })}\n\n`,
      ]
      return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } })
    },
  })
  const handler = createProxyHandler({
    getAccount: (slug) => (slug === "tester" ? account : undefined),
    store,
    localToken: "local-token",
    upstreamBase: `http://127.0.0.1:${upstream.port}`,
  })
  const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: handler })
  return { store, account, proxy, upstream, seenStore: () => seenStoreFlag }
}

const call = (proxy: ReturnType<typeof Bun.serve>, slug: string, body: unknown, token = "local-token") =>
  fetch(`http://127.0.0.1:${proxy.port}/v1/acct/${slug}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  })

test("streams upstream SSE, forces store:false, records usage + rollup", async () => {
  const { store, proxy, upstream, seenStore } = await setup()
  try {
    const res = await call(proxy, "tester", { model: "gpt-test", stream: true, input: [] })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain("response.completed")
    expect(seenStore()).toBe(false)

    // usage recording is async (stream done) — give it a tick via latestEvents scan retry
    let events: Awaited<ReturnType<typeof store.latestEvents>> | undefined
    /* oxlint-disable no-await-in-loop -- Poll asynchronous writes between store reads. */
    for (let i = 0; i < 20; i++) {
      events = await store.latestEvents({ from: 0, to: Date.now() + 1000 })
      if (events.events.length > 0) break
      await new Promise((r) => setTimeout(r, 25))
    }
    /* oxlint-enable no-await-in-loop */
    expect(events?.events).toHaveLength(1)
    expect(events?.events[0]?.inputTokens).toBe(100)
    expect(events?.events[0]?.cachedTokens).toBe(40)
    expect(events?.events[0]?.responseModel).toBe("gpt-test-2026")
  } finally {
    proxy.stop(true)
    upstream.stop(true)
  }
})

test("rejects models the pinned account lacks, without calling upstream", async () => {
  const { proxy, upstream } = await setup()
  try {
    const res = await call(proxy, "tester", { model: "gpt-other", stream: true, input: [] })
    expect(res.status).toBe(404)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe("model_not_available")
  } finally {
    proxy.stop(true)
    upstream.stop(true)
  }
})

test("codex requests pin the session cache key and send developer prompts", async () => {
  const account = fixtureAccount()
  let seen: { session: string | null; thread: string | null; body: Record<string, unknown> } | undefined
  const upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      seen = {
        session: req.headers.get("session-id"),
        thread: req.headers.get("thread-id"),
        body: (await req.json()) as Record<string, unknown>,
      }
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response: { usage: {} } })}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  const handler = createProxyHandler({
    getAccount: () => account,
    store: createStore(fakeStorage()),
    localToken: "local-token",
    upstreamBase: `http://127.0.0.1:${upstream.port}`,
  })
  try {
    const res = await handler(
      new Request("http://localhost/v1/acct/tester/responses", {
        method: "POST",
        headers: {
          authorization: "Bearer local-token",
          "content-type": "application/json",
          "session-id": "ses_cache",
        },
        body: JSON.stringify({
          model: "gpt-test",
          stream: true,
          store: true,
          temperature: 0,
          opencodeCompaction: { enabled: true },
          opencodeHostAgent: "build",
          opencodeFutureControl: true,
          previous_response_id: "resp_old",
          prompt_cache_key: "per-request",
          prompt_cache_retention: "24h",
          input: [
            { role: "system", content: "Be brief." },
            { role: "user", content: "Hi" },
          ],
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(seen?.session).toBe("ses_cache")
    expect(seen?.thread).toBe("ses_cache")
    expect(seen?.body.prompt_cache_key).toBe("ses_cache")
    expect(seen?.body.prompt_cache_retention).toBeUndefined()
    expect(seen?.body.previous_response_id).toBeUndefined()
    expect(seen?.body.opencodeCompaction).toBeUndefined()
    expect(seen?.body.opencodeHostAgent).toBeUndefined()
    expect(seen?.body.opencodeFutureControl).toBeUndefined()
    expect(seen?.body.temperature).toBeUndefined()
    expect(seen?.body.store).toBe(false)
    expect(seen?.body.input).toEqual([
      { role: "developer", content: "Be brief." },
      { role: "user", content: "Hi" },
    ])
  } finally {
    upstream.stop(true)
  }
})

test("siwc accounts call the Responses API and drop unsupported fields", async () => {
  const account = parseAccountFile("/tmp/siwc.json", {
    access_token: "plan-access",
    refresh_token: "plan-refresh",
    client_id: "oaiapp_test",
    account_id: "sub-1",
    email: "plan@example.com",
    expired: "2099-01-01T00:00:00Z",
  })
  account.slug = "plan"
  account.models = ["gpt-6.1-sol"]
  let seen:
    | { url: string; authorization: string | null; account: string | null; body: Record<string, unknown> }
    | undefined
  const upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      seen = {
        url: req.url,
        authorization: req.headers.get("authorization"),
        account: req.headers.get("chatgpt-account-id"),
        body: (await req.json()) as Record<string, unknown>,
      }
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response: { usage: {} } })}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  const handler = createProxyHandler({
    getAccount: () => account,
    store: createStore(fakeStorage()),
    localToken: "local-token",
    upstreamBase: "http://127.0.0.1:1",
    responsesBase: `http://127.0.0.1:${upstream.port}`,
  })
  try {
    const res = await handler(
      new Request("http://localhost/v1/acct/plan/responses", {
        method: "POST",
        headers: { authorization: "Bearer local-token", "content-type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.1-sol",
          temperature: 0,
          opencodeCompaction: { enabled: true },
          opencodeHostAgent: "build",
          previous_response_id: "resp_old",
          store: true,
          stream: false,
          input: [
            { role: "system", content: "Be brief." },
            { role: "user", content: "Hi" },
          ],
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(seen?.url).toBe(`http://127.0.0.1:${upstream.port}/responses`)
    expect(seen?.authorization).toBe("Bearer plan-access")
    expect(seen?.account).toBeNull()
    expect(seen?.body.temperature).toBeUndefined()
    expect(seen?.body.opencodeCompaction).toBeUndefined()
    expect(seen?.body.opencodeHostAgent).toBeUndefined()
    expect(seen?.body.previous_response_id).toBeUndefined()
    expect(seen?.body.store).toBe(false)
    expect(seen?.body.stream).toBe(true)
    expect(seen?.body.instructions).toBe("Be brief.")
    expect(seen?.body.input).toEqual([{ role: "user", content: "Hi" }])
  } finally {
    upstream.stop(true)
  }
})

test("compaction forwards complete input without enabling streaming", async () => {
  const account = fixtureAccount()
  let seen: { url: string; body: Record<string, unknown> } | undefined
  const upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      seen = {
        url: req.url,
        body: (await req.json()) as Record<string, unknown>,
      }
      return Response.json({
        object: "response.compaction",
        output: [{ type: "compaction", encrypted_content: "checkpoint" }],
        usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
      })
    },
  })
  const handler = createProxyHandler({
    getAccount: () => account,
    store: createStore(fakeStorage()),
    localToken: "local-token",
    upstreamBase: `http://127.0.0.1:${upstream.port}`,
  })
  try {
    const input = [
      { role: "developer", content: "Keep the full context." },
      { role: "user", content: [{ type: "input_text", text: "Compact this" }] },
    ]
    const res = await handler(
      new Request("http://localhost/v1/acct/tester/responses/compact", {
        method: "POST",
        headers: { authorization: "Bearer local-token", "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-test", input, previous_response_id: "resp-old" }),
      }),
    )
    expect(res.status).toBe(200)
    expect(seen?.url).toBe(`http://127.0.0.1:${upstream.port}/responses/compact`)
    expect(seen?.body.input).toEqual(input)
    expect(seen?.body.previous_response_id).toBeUndefined()
    expect(seen?.body.stream).toBeUndefined()
    expect((await res.json()).object).toBe("response.compaction")
  } finally {
    upstream.stop(true)
  }
})

test("codex route stores 5-hour and weekly windows from codex.rate_limits", async () => {
  const { store, account, proxy, upstream } = await setup()
  account.models = ["gpt-quota"]
  try {
    const res = await call(proxy, "tester", { model: "gpt-quota", stream: true, input: [] })
    expect(res.status).toBe(200)
    await res.text()
    let quota: Awaited<ReturnType<typeof store.latestQuota>> = []
    /* oxlint-disable no-await-in-loop -- Poll asynchronous writes between store reads. */
    for (let i = 0; i < 20; i++) {
      quota = await store.latestQuota(account.id)
      if (quota.length > 0) break
      await new Promise((r) => setTimeout(r, 25))
    }
    /* oxlint-enable no-await-in-loop */
    expect(quota[0]?.planType).toBe("plus")
    expect(quota[0]?.windows).toEqual([
      { name: "primary", usedPercent: 42, resetsAt: 1_900_000_000_000 },
      { name: "secondary", usedPercent: 7, resetsAt: 1_900_100_000_000 },
    ])
  } finally {
    proxy.stop(true)
    upstream.stop(true)
  }
})

test("codex route stores limits from response.subscription_usage", async () => {
  const { store, account, proxy, upstream } = await setup()
  account.models = ["gpt-subscription"]
  try {
    const res = await call(proxy, "tester", { model: "gpt-subscription", stream: true, input: [] })
    expect(res.status).toBe(200)
    await res.text()
    let quota: Awaited<ReturnType<typeof store.latestQuota>> = []
    /* oxlint-disable no-await-in-loop -- Poll asynchronous writes between store reads. */
    for (let i = 0; i < 20; i++) {
      quota = await store.latestQuota(account.id)
      if (quota.length > 0) break
      await new Promise((r) => setTimeout(r, 25))
    }
    /* oxlint-enable no-await-in-loop */
    expect(quota[0]).toMatchObject({
      planType: "plus",
      windows: [
        { name: "primary", usedPercent: 35, resetsAt: 1_900_000_000_000 },
        { name: "secondary", usedPercent: 18, resetsAt: 1_900_100_000_000 },
      ],
    })
  } finally {
    proxy.stop(true)
    upstream.stop(true)
  }
})

test("records 429 and quota headers, rejects bad local token", async () => {
  const { store, account, proxy, upstream } = await setup()
  account.models = ["gpt-429"]
  try {
    const bad = await call(proxy, "tester", { model: "gpt-429", input: [] }, "wrong")
    expect(bad.status).toBe(401)

    const res = await call(proxy, "tester", { model: "gpt-429", input: [] })
    expect(res.status).toBe(429)
    const quota = await store.latestQuota(account.id)
    expect(quota.length).toBeGreaterThan(0)
  } finally {
    proxy.stop(true)
    upstream.stop(true)
  }
})

test("upstream HTTP failure is logged without tokens or the response body", async () => {
  const { createPluginLog } = await import("../src/pluginLog")
  const account = fixtureAccount()
  const log = createPluginLog()
  const upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("secret-body-token fake-access", { status: 502 }),
  })
  const handler = createProxyHandler({
    getAccount: () => account,
    store: createStore(fakeStorage()),
    localToken: "local-token",
    upstreamBase: `http://127.0.0.1:${upstream.port}`,
    log,
  })
  try {
    const res = await handler(
      new Request("http://localhost/v1/acct/tester/responses", {
        method: "POST",
        headers: { authorization: "Bearer local-token", "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-test", input: [] }),
      }),
    )
    expect(res.status).toBe(502)
    const text = log
      .recent()
      .map((line) => line.message)
      .join("\n")
    expect(log.recent().some((line) => line.level === "error" && line.message.includes("HTTP 502"))).toBe(true)
    expect(text).not.toContain("local-token")
    expect(text).not.toContain("fake-access")
    expect(text).not.toContain("fake-refresh")
    expect(text).not.toContain("secret-body-token")
  } finally {
    upstream.stop(true)
  }
})
