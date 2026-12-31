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

const DAY = 86_400_000
const event = (ts: number, extra: Record<string, unknown> = {}) => ({
  ts,
  accountID: "acct",
  model: "gpt-test",
  inputTokens: 10,
  outputTokens: 1,
  failed: false,
  stream: true,
  ...extra,
})

/** Counts the entries each scan returns, to show reads stay inside the requested range. */
function countingStorage() {
  const inner = fakeStorage()
  const seen: string[] = []
  const storage: StorageLike = {
    ...inner,
    async scan(options) {
      const page = await inner.scan(options)
      seen.push(...page.entries.map((entry) => entry.key))
      return page
    },
  }
  return { storage, seen }
}

test("usage totals read only the rollups for the requested days", async () => {
  const { storage, seen } = countingStorage()
  const store = createStore(storage, { timeZone: "UTC" })
  const start = Date.parse("2026-01-01T12:00:00Z")
  await Promise.all(Array.from({ length: 10 }, (_, day) => store.insertEvent(event(start + day * DAY))))
  seen.length = 0
  const summary = await store.overview(start + 3 * DAY, start + 5 * DAY)
  expect(summary.total.requests).toBe(3)
  expect(summary.byDay.map((row) => row.day)).toEqual(["2026-01-04", "2026-01-05", "2026-01-06"])
  // Reading starts at the first day in range; nothing earlier is fetched.
  const aggregates = seen.filter((key) => key.startsWith("agg/"))
  expect(aggregates.every((key) => key >= "agg/2026-01-04")).toBe(true)
})

test("rollup reads stop at the last day instead of paging through later days", async () => {
  const inner = fakeStorage()
  let pages = 0
  const storage: StorageLike = {
    ...inner,
    async scan(options) {
      pages++
      return inner.scan({ ...options, limit: 2 })
    },
  }
  const store = createStore(storage, { timeZone: "UTC" })
  const start = Date.parse("2026-01-01T12:00:00Z")
  await Promise.all(Array.from({ length: 30 }, (_, day) => store.insertEvent(event(start + day * DAY))))
  pages = 0
  expect((await store.overview(start, start + DAY)).total.requests).toBe(2)
  expect(pages).toBeLessThanOrEqual(2)
})

test("latest events are the newest ones, newest first, however many older events exist", async () => {
  const store = createStore(fakeStorage(), { timeZone: "UTC" })
  const now = Date.parse("2026-01-20T12:00:00Z")
  await Promise.all(Array.from({ length: 40 }, (_, i) => store.insertEvent(event(now - 6 * DAY + i * 60_000))))
  await Promise.all(Array.from({ length: 3 }, (_, i) => store.insertEvent(event(now - i * 1_000, { failed: i === 1 }))))
  const { events } = await store.latestEvents({ from: now - 7 * DAY, to: now, limit: 5 })
  expect(events.map((row) => row.ts)).toEqual([
    now,
    now - 1_000,
    now - 2_000,
    now - 6 * DAY + 39 * 60_000,
    now - 6 * DAY + 38 * 60_000,
  ])
  const failed = await store.latestEvents({ from: now - 7 * DAY, to: now, failed: true })
  expect(failed.events.map((row) => row.ts)).toEqual([now - 1_000])
  const outside = await store.latestEvents({ from: now - 7 * DAY, to: now - 7 * DAY + 1, limit: 5 })
  expect(outside.events).toEqual([])
})

const reading = (ts: number, usedPercent: number) => ({
  ts,
  windows: [{ name: "primary", usedPercent, resetsAt: 9 }],
})

test("quota history only grows when the reading changes", async () => {
  const store = createStore(fakeStorage(), { timeZone: "UTC" })
  await store.saveQuota("a", undefined, reading(1, 10))
  await store.saveQuota("a", undefined, reading(2, 10))
  await store.saveQuota("a", undefined, reading(3, 10))
  await store.saveQuota("a", undefined, reading(4, 12))
  expect((await store.quotaHistory("a")).map((row) => row.ts)).toEqual([1, 4])
  expect((await store.latestQuota("a"))[0]?.ts).toBe(4)
})

test("pruning drops old events and quota history but keeps totals and latest readings", async () => {
  const store = createStore(fakeStorage(), { timeZone: "UTC" })
  const now = Date.parse("2026-03-01T00:00:00Z")
  await store.insertEvent(event(now - 40 * DAY))
  await store.insertEvent(event(now - 10 * DAY))
  await store.saveQuota("a", undefined, { ts: now - 9 * DAY, windows: [{ name: "primary", usedPercent: 1 }] })
  await store.saveQuota("a", undefined, { ts: now - 1 * DAY, windows: [{ name: "primary", usedPercent: 2 }] })
  expect(await store.pruneEvents(now - 30 * DAY)).toBe(1)
  expect(await store.pruneQuotaHistory(now - 7 * DAY)).toBe(1)
  expect((await store.scanAll("ev/")).length).toBe(1)
  expect((await store.overview(now - 60 * DAY, now)).total.requests).toBe(2)
  expect((await store.quotaHistory("a")).map((row) => row.ts)).toEqual([now - DAY])
  expect((await store.latestQuota("a"))[0]?.ts).toBe(now - DAY)
})
