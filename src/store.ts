import type { Types } from "effect"
import { randomUUID } from "node:crypto"
import type { CpaRpcOutput } from "./rpc"

/** Structural subset of the server part's ctx.storage (Promise API). */
export interface StorageLike {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan(options: {
    prefix: string
    after?: string
    limit?: number
  }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>
}

export type Price = Omit<CpaRpcOutput<"setPrice">, "model">
export type UsageEvent = CpaRpcOutput<"requestEvents">["events"][number]
export type Rollup = Types.Mutable<CpaRpcOutput<"overview">["total"]>
export type QuotaSnapshot = Omit<CpaRpcOutput<"quota">["snapshots"][number], "key">
export type QuotaWindow = QuotaSnapshot["windows"][number]

const emptyRollup = (): Rollup => ({
  requests: 0,
  failed: 0,
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cachedTokens: 0,
  totalTokens: 0,
  latencyMsSum: 0,
  ttftMsSum: 0,
  ttftCount: 0,
  costUsd: 0,
  costKnown: 0,
})

const tsKey = (ts: number) => String(ts).padStart(13, "0")
const DAY_MS = 86_400_000

function addToRollup(rollup: Rollup, event: UsageEvent) {
  rollup.requests += 1
  if (event.failed) rollup.failed += 1
  rollup.inputTokens += event.inputTokens ?? 0
  rollup.outputTokens += event.outputTokens ?? 0
  rollup.reasoningTokens += event.reasoningTokens ?? 0
  rollup.cachedTokens += event.cachedTokens ?? 0
  rollup.totalTokens += event.totalTokens ?? 0
  rollup.latencyMsSum += event.latencyMs ?? 0
  if (event.ttftMs !== undefined) {
    rollup.ttftMsSum += event.ttftMs
    rollup.ttftCount += 1
  }
  if (event.costAvailable && event.costUsd !== undefined) {
    rollup.costUsd += event.costUsd
    rollup.costKnown += 1
  }
}

const windowsKey = (snapshot: QuotaSnapshot) =>
  snapshot.windows.map((window) => `${window.name}:${window.usedPercent}:${window.resetsAt}`).join("|")

/** Two readings of the same quota, ignoring when they were taken. */
function sameReading(a: QuotaSnapshot, b: QuotaSnapshot) {
  return a.planType === b.planType && a.availableResets === b.availableResets && windowsKey(a) === windowsKey(b)
}

function priceEvent(event: UsageEvent, price: Price | undefined): UsageEvent {
  if (!price || event.inputTokens === undefined || event.outputTokens === undefined) {
    return { ...event, costUsd: undefined, costAvailable: false }
  }
  const cached = event.cachedTokens ?? 0
  const costUsd =
    ((event.inputTokens - cached) * price.inputPer1M +
      cached * price.cacheReadPer1M +
      event.outputTokens * price.outputPer1M) /
    1_000_000
  return { ...event, costUsd, costAvailable: true }
}

export function createStore(storage: StorageLike, opts: { timeZone?: string } = {}) {
  const timeZone = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const dayFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  let queue: Promise<unknown> = Promise.resolve()

  const dayKey = (ts: number) => dayFmt.format(new Date(ts))

  async function scanAll(prefix: string) {
    const entries: { key: string; value: unknown }[] = []
    let after: string | undefined
    /* oxlint-disable no-await-in-loop -- Storage cursors and rollup writes depend on the preceding operation. */
    for (;;) {
      const page = await storage.scan({ prefix, after, limit: 1000 })
      entries.push(...page.entries)
      if (!page.next) return entries
      after = page.next
    }
    /* oxlint-enable no-await-in-loop */
  }

  /** Reads keys after `after` in order, until `done(key)` says to stop or the prefix runs out. */
  async function scanUntil(prefix: string, after: string, done: (key: string) => boolean) {
    const entries: { key: string; value: unknown }[] = []
    let cursor = after
    /* oxlint-disable no-await-in-loop -- Storage cursors depend on the preceding page. */
    for (;;) {
      const page = await storage.scan({ prefix, after: cursor, limit: 1000 })
      for (const entry of page.entries) {
        if (done(entry.key)) return entries
        entries.push(entry)
      }
      if (!page.next) return entries
      cursor = page.next
    }
    /* oxlint-enable no-await-in-loop */
  }

  async function getPrice(model: string): Promise<Price | undefined> {
    return (await storage.get(`price/${model}`)) as Price | undefined
  }

  async function setPrice(model: string, price: Price) {
    await storage.set(`price/${model}`, price)
  }

  async function insertEvent(event: UsageEvent): Promise<UsageEvent> {
    const priced = priceEvent(event, await getPrice(event.model))
    const run = async () => {
      await storage.set(`ev/${tsKey(priced.ts)}/${randomUUID()}`, priced)
      const key = `agg/${dayKey(priced.ts)}/${priced.accountID}/${priced.model}`
      const rollup = ((await storage.get(key)) as Rollup | undefined) ?? emptyRollup()
      addToRollup(rollup, priced)
      await storage.set(key, rollup)
      return priced
    }
    // Single-writer serialization: event + rollup dual-write must not interleave.
    const result = queue.then(run, run)
    queue = result.catch(() => undefined)
    return result
  }

  async function modelsFor(accountID: string): Promise<string[]> {
    const rows = await scanAll(`model/${accountID}/`)
    return rows.map((row) => row.key.slice(`model/${accountID}/`.length)).toSorted()
  }

  async function setModelSeen(
    accountID: string,
    modelID: string,
    source: string,
    meta?: { contextWindow?: number; efforts?: string[] },
  ) {
    const key = `model/${accountID}/${modelID}`
    const now = Date.now()
    const prev = (await storage.get(key)) as { firstSeenAt?: number } | undefined
    await storage.set(key, {
      source,
      firstSeenAt: prev?.firstSeenAt ?? now,
      lastSeenAt: now,
      contextWindow: meta?.contextWindow,
      efforts: meta?.efforts,
    })
  }

  async function modelsDetail(accountID: string) {
    const rows = await scanAll(`model/${accountID}/`)
    return rows
      .map((row) => {
        const value = row.value as { contextWindow?: number; efforts?: string[] }
        return {
          id: row.key.slice(`model/${accountID}/`.length),
          contextWindow: value.contextWindow,
          efforts: value.efforts ?? [],
        }
      })
      .toSorted((a, b) => a.id.localeCompare(b.id))
  }

  async function saveQuota(accountID: string, model: string | undefined, snap: QuotaSnapshot) {
    const segment = model ?? ""
    const latestKey = `quota/latest/${accountID}/${segment}`
    const previous = (await storage.get(latestKey)) as QuotaSnapshot | undefined
    // Response-header snapshots carry no reset count; keep the last one the usage endpoint reported
    // until the next poll replaces it, rather than blanking it on every proxied request.
    if (snap.availableResets === undefined && model === undefined && previous?.availableResets !== undefined)
      snap = {
        ...snap,
        availableResets: previous.availableResets,
        ...(previous.resetCredits ? { resetCredits: previous.resetCredits } : {}),
      }
    await storage.set(latestKey, snap)
    // History keeps changes only. Polling every minute would otherwise add 1,440 identical entries a day per account.
    if (!previous || !sameReading(previous, snap))
      await storage.set(`quota/${accountID}/${segment}/${tsKey(snap.ts)}`, snap)
  }

  async function latestQuota(accountID?: string) {
    const rows = await scanAll(accountID ? `quota/latest/${accountID}/` : "quota/latest/")
    return rows.map((row) => Object.assign({ key: row.key }, row.value as QuotaSnapshot))
  }

  /** Rollups for the days in range only. Keys sort by day, so reading starts at `fromDay` and stops after `toDay`. */
  async function aggRows(fromDay: string, toDay: string) {
    const rows = await scanUntil("agg/", `agg/${fromDay}`, (key) => (key.split("/")[1] ?? "") > toDay)
    return rows.map((row) => {
      const parts = row.key.split("/")
      return Object.assign(
        {
          day: parts[1] ?? "",
          accountID: parts[2] ?? "",
          model: parts.slice(3).join("/"),
        },
        row.value as Rollup,
      )
    })
  }

  const sumRollups = (rows: Rollup[]) =>
    rows.reduce((acc, row) => {
      acc.requests += row.requests
      acc.failed += row.failed
      acc.inputTokens += row.inputTokens
      acc.outputTokens += row.outputTokens
      acc.reasoningTokens += row.reasoningTokens
      acc.cachedTokens += row.cachedTokens
      acc.totalTokens += row.totalTokens
      acc.latencyMsSum += row.latencyMsSum
      acc.ttftMsSum += row.ttftMsSum
      acc.ttftCount += row.ttftCount
      acc.costUsd += row.costUsd
      acc.costKnown += row.costKnown
      return acc
    }, emptyRollup())

  async function overview(from: number, to: number) {
    const rows = await aggRows(dayKey(from), dayKey(to))
    return summarizeUsage(rows)
  }

  /** Calendar-day periods in the configured reporting time zone, inclusive of today. */
  async function overviewForDays(days: number) {
    const today = dayKey(Date.now())
    const start = new Date(`${today}T00:00:00Z`)
    start.setUTCDate(start.getUTCDate() - (days - 1))
    return summarizeUsage(await aggRows(start.toISOString().slice(0, 10), today))
  }

  function summarizeUsage(rows: Awaited<ReturnType<typeof aggRows>>) {
    const byModel = new Map<string, Rollup[]>()
    for (const row of rows) byModel.set(row.model, [...(byModel.get(row.model) ?? []), row])
    return {
      total: sumRollups(rows),
      byModel: [...byModel.entries()].map(([model, list]) => Object.assign({ model }, sumRollups(list))),
      byDay: [...new Set(rows.map((r) => r.day))]
        .toSorted()
        .map((day) => Object.assign({ day }, sumRollups(rows.filter((row) => row.day === day)))),
    }
  }

  async function byAccount(from: number, to: number) {
    const rows = await aggRows(dayKey(from), dayKey(to))
    const grouped = new Map<string, Rollup[]>()
    for (const row of rows) grouped.set(row.accountID, [...(grouped.get(row.accountID) ?? []), row])
    return [...grouped.entries()].map(([accountID, list]) => Object.assign({ accountID }, sumRollups(list)))
  }

  async function latestEvents(input: {
    from: number
    to: number
    accountID?: string
    model?: string
    failed?: boolean
    limit?: number
  }) {
    const limit = input.limit ?? 50
    const matches = (event: UsageEvent) =>
      (!input.accountID || event.accountID === input.accountID) &&
      (!input.model || event.model === input.model) &&
      (input.failed === undefined || event.failed === input.failed)
    const newestFirst: UsageEvent[] = []
    let scanned = 0
    // Events are stored oldest first, so read one-day windows from the newest backwards until enough match.
    /* oxlint-disable no-await-in-loop -- Each window is read only if the newer ones did not fill the limit. */
    for (let end = input.to + 1; end > input.from && newestFirst.length < limit; end -= DAY_MS) {
      const stop = `ev/${tsKey(end)}`
      const window = await scanUntil("ev/", `ev/${tsKey(Math.max(input.from, end - DAY_MS))}`, (key) => key >= stop)
      scanned += window.length
      for (const entry of window.toReversed()) {
        const event = entry.value as UsageEvent
        if (!matches(event)) continue
        newestFirst.push(event)
        if (newestFirst.length === limit) break
      }
    }
    /* oxlint-enable no-await-in-loop */
    return { events: newestFirst, scanned }
  }

  async function quotaHistory(accountID?: string, model?: string, limit = 100) {
    const rows = await scanAll(accountID ? `quota/${accountID}/` : "quota/")
    return rows
      .filter((row) => !row.key.startsWith("quota/latest/"))
      .filter((row) => !model || row.key.split("/")[2] === model)
      .slice(-limit)
      .map((row) => Object.assign({ key: row.key }, row.value as QuotaSnapshot))
  }

  async function rebuildRollups() {
    const events = await scanAll("ev/")
    /* oxlint-disable no-await-in-loop -- Storage cursors and rollup writes depend on the preceding operation. */
    for (const row of await scanAll("agg/")) await storage.remove(row.key)
    for (const row of events) {
      const event = row.value as UsageEvent
      const key = `agg/${dayKey(event.ts)}/${event.accountID}/${event.model}`
      const rollup = ((await storage.get(key)) as Rollup | undefined) ?? emptyRollup()
      addToRollup(rollup, event)
      await storage.set(key, rollup)
    }
    /* oxlint-enable no-await-in-loop */
    return { events: events.length }
  }

  /** Removes request events before `beforeTs`. Daily rollups stay, so totals survive. */
  async function pruneEvents(beforeTs: number) {
    const stale = await scanUntil("ev/", "ev/", (key) => key >= `ev/${tsKey(beforeTs)}`)
    /* oxlint-disable no-await-in-loop -- One removal at a time keeps storage writes serial. */
    for (const entry of stale) await storage.remove(entry.key)
    /* oxlint-enable no-await-in-loop */
    return stale.length
  }

  /** Removes quota history before `beforeTs`. The latest reading for each account is kept. */
  async function pruneQuotaHistory(beforeTs: number) {
    const cutoff = tsKey(beforeTs)
    let removed = 0
    let after = "quota/"
    /* oxlint-disable no-await-in-loop -- Storage cursors depend on the preceding page. */
    for (;;) {
      const page = await storage.scan({ prefix: "quota/", after, limit: 1000 })
      for (const entry of page.entries) {
        if (entry.key.startsWith("quota/latest/") || (entry.key.split("/").at(-1) ?? "") >= cutoff) continue
        await storage.remove(entry.key)
        removed += 1
      }
      if (!page.next) return removed
      after = page.next
    }
    /* oxlint-enable no-await-in-loop */
  }

  return {
    scanAll,
    getPrice,
    setPrice,
    insertEvent,
    modelsFor,
    modelsDetail,
    setModelSeen,
    saveQuota,
    latestQuota,
    overview,
    overviewForDays,
    byAccount,
    latestEvents,
    quotaHistory,
    rebuildRollups,
    pruneEvents,
    pruneQuotaHistory,
    dayKey,
  }
}

export type Store = ReturnType<typeof createStore>
