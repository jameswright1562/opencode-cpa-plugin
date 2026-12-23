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
      rollup.requests += 1
      if (priced.failed) rollup.failed += 1
      rollup.inputTokens += priced.inputTokens ?? 0
      rollup.outputTokens += priced.outputTokens ?? 0
      rollup.reasoningTokens += priced.reasoningTokens ?? 0
      rollup.cachedTokens += priced.cachedTokens ?? 0
      rollup.totalTokens += priced.totalTokens ?? 0
      rollup.latencyMsSum += priced.latencyMs ?? 0
      if (priced.ttftMs !== undefined) {
        rollup.ttftMsSum += priced.ttftMs
        rollup.ttftCount += 1
      }
      if (priced.costAvailable && priced.costUsd !== undefined) {
        rollup.costUsd += priced.costUsd
        rollup.costKnown += 1
      }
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
    // Response-header snapshots carry no reset count; keep the last one the usage endpoint reported
    // until the next poll replaces it, rather than blanking it on every proxied request.
    if (snap.availableResets === undefined && model === undefined) {
      const previous = (await storage.get(`quota/latest/${accountID}/`)) as QuotaSnapshot | undefined
      if (previous?.availableResets !== undefined)
        snap = {
          ...snap,
          availableResets: previous.availableResets,
          ...(previous.resetCredits ? { resetCredits: previous.resetCredits } : {}),
        }
    }
    await storage.set(`quota/latest/${accountID}/${segment}`, snap)
    await storage.set(`quota/${accountID}/${segment}/${tsKey(snap.ts)}`, snap)
  }

  async function latestQuota(accountID?: string) {
    const rows = await scanAll(accountID ? `quota/latest/${accountID}/` : "quota/latest/")
    return rows.map((row) => Object.assign({ key: row.key }, row.value as QuotaSnapshot))
  }

  async function aggRows(fromDay: string, toDay: string) {
    const rows = await scanAll("agg/")
    return rows
      .map((row) => {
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
      .filter((row) => row.day >= fromDay && row.day <= toDay)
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
    const matched: UsageEvent[] = []
    let scanned = 0
    let after = `ev/${tsKey(input.from)}`
    /* oxlint-disable no-await-in-loop -- Storage cursors and rollup writes depend on the preceding operation. */
    for (;;) {
      const page = await storage.scan({ prefix: "ev/", after, limit: 1000 })
      for (const entry of page.entries) {
        scanned += 1
        const event = entry.value as UsageEvent
        if (event.ts > input.to) continue
        if (input.accountID && event.accountID !== input.accountID) continue
        if (input.model && event.model !== input.model) continue
        if (input.failed !== undefined && event.failed !== input.failed) continue
        matched.push(event)
      }
      if (!page.next) break
      after = page.next
      if (scanned > 20_000) break
    }
    /* oxlint-enable no-await-in-loop */
    return { events: matched.slice(-limit).toReversed(), scanned }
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
      await storage.set(key, rollup)
    }
    /* oxlint-enable no-await-in-loop */
    return { events: events.length }
  }

  async function pruneEvents(beforeTs: number) {
    const cutoff = `ev/${tsKey(beforeTs)}/`
    let removed = 0
    /* oxlint-disable no-await-in-loop -- Storage cursors and rollup writes depend on the preceding operation. */
    for (;;) {
      const page = await storage.scan({ prefix: "ev/", limit: 1000 })
      const stale = page.entries.filter((entry) => entry.key < cutoff)
      if (stale.length === 0) return removed
      for (const entry of stale) {
        await storage.remove(entry.key)
        removed += 1
      }
      if (!page.next) return removed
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
    dayKey,
  }
}

export type Store = ReturnType<typeof createStore>
