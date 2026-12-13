import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { formatReset, quotaPercent, quotasByAccount } from "../src/quota"
import { useCpaData } from "../src/useCpaData"
import type { CpaAccount, CpaDataSource, QuotaSnapshot } from "../src/cpaData"

const account: CpaAccount = {
  id: "one",
  slug: "personal",
  email: "demo@example.com",
  planType: "plus",
  models: ["test-model"],
}
const snapshot = (key: string, ts = 1, usedPercent = 24): QuotaSnapshot => ({
  key,
  ts,
  windows: [{ name: "primary", usedPercent }],
})

function source(overrides: Partial<CpaDataSource> = {}): CpaDataSource {
  return {
    accounts: async () => [account],
    overview: async () => ({ total: { requests: 3, totalTokens: 200, failed: 0 } }),
    quota: async () => [snapshot("quota/latest/one/")],
    refreshAccount: async () => undefined,
    ...overrides,
  }
}

function model(loader: CpaDataSource) {
  return createRoot((dispose) => ({ data: useCpaData(loader, { includeUsage: true }), dispose }))
}

test("account mutations arriving during an older poll trigger a fresh follow-up read", async () => {
  let finish: (value: CpaAccount[]) => void = () => undefined
  let calls = 0
  const loader = source({
    accounts: () =>
      ++calls === 1
        ? new Promise((resolve) => {
            finish = resolve
          })
        : Promise.resolve([]),
  })
  const { data, dispose } = model(loader)
  try {
    const older = data.reload()
    const changed = data.invalidate()
    finish([account])
    await older
    await changed
    expect(calls).toBe(2)
    expect(data.accounts()).toEqual([])
  } finally {
    dispose()
  }
})

test("account-wide quotas take precedence over model-specific scans and stale snapshots", () => {
  const accountWide = snapshot("quota/latest/one/", 5)
  const rows = [
    snapshot("quota/latest/one/model", 20),
    accountWide,
    snapshot("quota/latest/one/", 1),
    snapshot("quota/latest/two/model", 2),
    snapshot("quota/latest/two/newer", 3),
    snapshot("invalid/path", 99),
  ]
  expect(quotasByAccount(rows)).toEqual({ one: accountWide, two: rows[4] })
  expect(quotasByAccount(rows.toReversed())).toEqual({ one: accountWide, two: rows[4] })
})

test("missing quota stays unknown and numeric quota values stay within the meter range", () => {
  expect(quotaPercent(undefined)).toBeUndefined()
  expect(quotaPercent(Number.NaN)).toBeUndefined()
  expect(quotaPercent(Infinity)).toBeUndefined()
  expect(quotaPercent(0)).toBe(0)
  expect(quotaPercent(-10)).toBe(0)
  expect(quotaPercent(104)).toBe(100)
})

test("reset labels distinguish unknown, due, minutes, and hours", () => {
  expect(formatReset(undefined, 100)).toBe("Reset time unavailable")
  expect(formatReset(99, 100)).toBe("Reset due")
  expect(formatReset(60_100, 100)).toBe("Resets in 1m")
  expect(formatReset(3_600_100, 100)).toBe("Resets in 1h")
})

test("a quota failure leaves accounts usable and shows an explicit partial-data error", async () => {
  const { data, dispose } = model(
    source({
      quota: async () => {
        throw new Error("offline")
      },
    }),
  )
  try {
    expect(await data.reload()).toBe(false)
    expect(data.accounts()).toEqual([account])
    expect(data.accountLoadFailed()).toBe(false)
    expect(data.quotas()).toEqual({})
    expect(data.errors().join(" ")).toContain("Quota data")
  } finally {
    dispose()
  }
})

test("an interrupted connection preserves previously loaded accounts and quotas", async () => {
  let offline = false
  const loader = source({
    accounts: async () => {
      if (offline) throw new Error("offline")
      return [account]
    },
  })
  const { data, dispose } = model(loader)
  try {
    await data.reload()
    offline = true
    expect(await data.reload()).toBe(false)
    expect(data.accounts()).toEqual([account])
    expect(data.quotas().one?.windows[0]?.usedPercent).toBe(24)
    expect(data.accountLoadFailed()).toBe(true)
  } finally {
    dispose()
  }
})

test("failed account refresh reports failure without claiming success or leaving the button busy", async () => {
  const { data, dispose } = model(
    source({
      refreshAccount: async () => {
        throw new Error("credential must not be displayed")
      },
    }),
  )
  try {
    await data.reload()
    await data.refreshAccount(account)
    expect(data.accountStatus().one).toBe("")
    expect(data.accountErrors().one).toContain("Could not refresh")
    expect(data.accountErrors().one).not.toContain("credential")
    expect(data.refreshing().one).toBe(false)
  } finally {
    dispose()
  }
})

test("a refreshed account waits for an older poll, then loads newer quotas", async () => {
  let finishPoll!: (rows: CpaAccount[]) => void
  let finishRefresh!: () => void
  let reads = 0
  let percent = 24
  const loader = source({
    accounts: () =>
      ++reads === 1
        ? new Promise((resolve) => {
            finishPoll = resolve
          })
        : Promise.resolve([account]),
    quota: async () => [snapshot("quota/latest/one/", 1, percent)],
    refreshAccount: () =>
      new Promise<void>((resolve) => {
        finishRefresh = () => {
          percent = 25
          resolve()
        }
      }),
  })
  const { data, dispose } = model(loader)
  try {
    const poll = data.reload()
    const refresh = data.refreshAccount(account)
    expect(data.refreshing().one).toBe(true)
    await data.refreshAccount(account)
    finishRefresh()
    finishPoll([account])
    await Promise.all([poll, refresh])
    expect(reads).toBe(2)
    expect(data.quotas().one?.windows[0]?.usedPercent).toBe(25)
    expect(data.accountStatus().one).toBe("Account refreshed.")
  } finally {
    dispose()
  }
})

test("a successful refresh with a failed reload does not report full success", async () => {
  const { data, dispose } = model(
    source({
      quota: async () => {
        throw new Error("offline")
      },
    }),
  )
  try {
    await data.refreshAccount(account)
    expect(data.accountStatus().one).toBe("")
    expect(data.accountErrors().one).toContain("latest data could not be loaded")
  } finally {
    dispose()
  }
})

test("disposing a view ignores an outstanding account response", async () => {
  let finish!: (rows: CpaAccount[]) => void
  const { data, dispose } = model(
    source({
      accounts: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    }),
  )
  const loading = data.reload()
  dispose()
  finish([account])
  expect(await loading).toBe(false)
  expect(data.accounts()).toEqual([])
})

test("changing reporting period ignores older responses and passes the selected period to the server", async () => {
  let range: "today" | "7d" | "30d" = "7d"
  let finishOld!: (value: { total: { requests: number; totalTokens: number; failed: number } }) => void
  const loader = source({
    overview: (selected) =>
      selected === "7d"
        ? new Promise((resolve) => {
            finishOld = resolve
          })
        : Promise.resolve({ total: { requests: 1, totalTokens: 50, failed: 0 } }),
  })
  const { data, dispose } = createRoot((cleanup) => ({
    data: useCpaData(loader, { includeUsage: true, preferences: () => ({ range, refreshIntervalSeconds: 0 }) }),
    dispose: cleanup,
  }))
  try {
    const old = data.reload()
    range = "today"
    await data.reload()
    expect(data.total()?.requests).toBe(1)
    finishOld({ total: { requests: 7, totalTokens: 350, failed: 0 } })
    expect(await old).toBe(false)
    expect(data.total()?.requests).toBe(1)
    expect(data.reloading()).toBe(false)
  } finally {
    dispose()
  }
})
