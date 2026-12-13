import { expect, test } from "bun:test"
import { parseAccountFile } from "../src/accounts"
import { createProxyHandler } from "../src/proxy"
import { createStore, type StorageLike } from "../src/store"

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
      const keys = [...map.keys()].filter((k) => k.startsWith(prefix) && (!after || k > after)).sort()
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
  const request = (model: string) =>
    new Request("http://localhost/v1/acct/tester/responses", {
      method: "POST",
      headers: { authorization: "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({ model }),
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

async function setup() {
  const store = createStore(fakeStorage(), { timeZone: "UTC" })
  await store.setPrice("gpt-test", { inputPer1M: 1, outputPer1M: 2, cacheReadPer1M: 0.1 })
  const account = fixtureAccount()
  let seenStoreFlag: unknown
  const upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as Record<string, any>
      seenStoreFlag = body.store
      if (body.model === "gpt-429") {
        return Response.json(
          { error: { type: "usage_limit_reached", message: "limit" } },
          { status: 429, headers: { "x-codex-primary-used-percent": "100" } },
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
    for (let i = 0; i < 20; i++) {
      events = await store.latestEvents({ from: 0, to: Date.now() + 1000 })
      if (events.events.length > 0) break
      await new Promise((r) => setTimeout(r, 25))
    }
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
