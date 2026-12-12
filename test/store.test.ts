import { expect, test } from "bun:test"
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

test("insertEvent prices once and rolls up", async () => {
  const store = createStore(fakeStorage(), { timeZone: "UTC" })
  await store.setPrice("gpt-test", { inputPer1M: 1, outputPer1M: 2, cacheReadPer1M: 0.1 })
  const event = await store.insertEvent({
    ts: Date.parse("2026-01-01T00:00:00Z"),
    accountID: "acct-1",
    model: "gpt-test",
    inputTokens: 1_000_000,
    cachedTokens: 0,
    outputTokens: 500_000,
    failed: false,
    stream: true,
  })
  expect(event.costUsd).toBe(2)
  expect(event.costAvailable).toBe(true)

  const [row] = await store.scanAll("agg/2026-01-01/acct-1/gpt-test")
  expect((row?.value as { requests: number }).requests).toBe(1)
})
