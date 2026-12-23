import { expect, test, spyOn } from "bun:test"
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
  expect(row?.value).toMatchObject({ requests: 1 })
})

test("reporting periods include exactly 1, 7 and 30 calendar days in the configured timezone", async () => {
  // London has crossed DST here: local Apr 1 begins at 23:00 UTC on Mar 31.
  const clock = spyOn(Date, "now").mockReturnValue(Date.parse("2026-03-31T23:30:00Z"))
  try {
    const store = createStore(fakeStorage(), { timeZone: "Europe/London" })
    await Promise.all(
      [
        "2026-03-02T12:00:00Z",
        "2026-03-03T12:00:00Z",
        "2026-03-25T12:00:00Z",
        "2026-03-26T12:00:00Z",
        "2026-03-31T22:59:00Z",
        "2026-03-31T23:01:00Z",
        "2026-04-01T23:01:00Z",
      ].map((ts) =>
        store.insertEvent({
          ts: Date.parse(ts),
          accountID: "one",
          model: "test",
          inputTokens: 1,
          outputTokens: 1,
          failed: false,
          stream: false,
        }),
      ),
    )
    expect((await store.overviewForDays(1)).total.requests).toBe(1)
    expect((await store.overviewForDays(7)).total.requests).toBe(3)
    expect((await store.overviewForDays(30)).total.requests).toBe(5)
    expect((await store.overviewForDays(7)).byDay.map((row) => row.day)).toEqual([
      "2026-03-26",
      "2026-03-31",
      "2026-04-01",
    ])
  } finally {
    clock.mockRestore()
  }
})

test("a header-only quota snapshot keeps the last reported reset count", async () => {
  const store = createStore(fakeStorage(), { timeZone: "UTC" })
  await store.saveQuota("a", undefined, { ts: 1, availableResets: 3, windows: [] })
  await store.saveQuota("a", undefined, { ts: 2, windows: [{ name: "primary", usedPercent: 5 }] })
  const [latest] = await store.latestQuota("a")
  expect(latest?.availableResets).toBe(3)
  expect(latest?.ts).toBe(2)
  await store.saveQuota("a", undefined, { ts: 3, availableResets: 0, windows: [] })
  expect((await store.latestQuota("a"))[0]?.availableResets).toBe(0)
})
