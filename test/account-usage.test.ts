import { expect, test } from "bun:test"
import { createAccountUsageReport, MAX_QUOTA_AGE_MS, type UsageAccount } from "../src/accountUsage"
import type { Store } from "../src/store"

const now = Date.parse("2026-12-13T12:00:00Z")
const account = (id: string, extra: Partial<UsageAccount> = {}): UsageAccount => ({
  id,
  slug: `user-${id}`,
  planType: "plus",
  models: ["gpt-test"],
  ...extra,
})
const snapshot = (id: string, usedPercent: number | undefined, extra: Record<string, unknown> = {}) => ({
  key: `quota/latest/${id}/`,
  ts: now - 10_000,
  windows: [
    { name: "primary", usedPercent, resetsAt: now + 3_600_000 },
    { name: "secondary", usedPercent: 10, resetsAt: now + 86_400_000 },
  ],
  ...extra,
})
const store = (quotas: Awaited<ReturnType<Store["latestQuota"]>>, usage: unknown[] = []) => ({
  latestQuota: async () => quotas,
  byAccount: async () => usage as Awaited<ReturnType<Store["byAccount"]>>,
})

test("all-account report joins token usage, quota/reset readings, and usable provider model IDs without credentials", async () => {
  const accounts = [
    { ...account("a"), accessToken: "SECRET", refreshToken: "REFRESH", email: "private@example.com" },
    account("b", { providerID: "cpa-custom" }),
  ]
  const report = await createAccountUsageReport({
    accounts,
    store: store(
      [snapshot("a", 70), snapshot("b", 20)],
      [{ accountID: "a", requests: 3, failed: 1, inputTokens: 10, outputTokens: 20, totalTokens: 30 }],
    ),
    input: { model: "gpt-test", refresh: false },
    now,
  })
  expect(report.accounts).toHaveLength(2)
  expect(report.accounts[0]?.usage).toMatchObject({ requests: 3, failedRequests: 1, totalTokens: 30 })
  expect(report.accounts[0]?.quota.snapshots[0]).toMatchObject({ ageSeconds: 10, stale: false })
  expect(report.accounts[0]?.quota.snapshots[0]?.windows[0]).toMatchObject({
    usedPercent: 70,
    remainingPercent: 30,
    resetsAt: new Date(now + 3_600_000).toISOString(),
    resetDue: false,
  })
  expect(report.recommendation).toMatchObject({ accountID: "b", modelID: "cpa-custom/gpt-test" })
  expect(report.accounts[1]?.usage.totalTokens).toBe(0)
  expect(report.accounts[1]?.usage.estimatedCostUsd).toBeNull()
  const output = JSON.stringify(report)
  expect(output).not.toContain("SECRET")
  expect(output).not.toContain("REFRESH")
  expect(output).not.toContain("private@example.com")
})

test("disabled, stale, exhausted, missing, incomplete and reset-due quotas are not recommended", async () => {
  const accounts = ["disabled", "old", "empty", "unknown", "incomplete", "due", "unsupported", "no-models"].map((id) =>
    account(id, {
      ...(id === "disabled" ? { providerEnabled: false } : {}),
      ...(id === "unsupported" ? { models: ["other"] } : {}),
      ...(id === "no-models" ? { models: [] } : {}),
    }),
  )
  const report = await createAccountUsageReport({
    accounts,
    store: store([
      snapshot("disabled", 0),
      snapshot("old", 0, { ts: now - MAX_QUOTA_AGE_MS - 1 }),
      snapshot("empty", 100),
      snapshot("incomplete", undefined),
      snapshot("due", 0, { windows: [{ name: "primary", usedPercent: 0, resetsAt: now }] }),
      snapshot("unsupported", 0),
      snapshot("no-models", 0),
    ]),
    input: { model: "gpt-test" },
    now,
  })
  expect(report.accounts.every((row) => !row.eligible)).toBe(true)
  expect(report.recommendation).toBeNull()
  expect(report.accounts.map((row) => row.reasons)).toEqual([
    ["provider_disabled"],
    ["quota_stale"],
    ["quota_exhausted"],
    ["quota_unknown"],
    ["quota_incomplete"],
    ["quota_reset_due"],
    ["model_unavailable"],
    ["no_models", "model_unavailable"],
  ])
})

test("relevant model-specific quotas constrain account-wide quotas and unrelated models do not", async () => {
  const quotas = [
    snapshot("a", 20),
    snapshot("a", 100, { key: "quota/latest/a/other" }),
    snapshot("a", 90, { key: "quota/latest/a/gpt-test" }),
    snapshot("b", 40),
  ]
  const filtered = await createAccountUsageReport({
    accounts: [account("a"), account("b")],
    store: store(quotas),
    input: { model: "gpt-test" },
    now,
  })
  expect(filtered.accounts[0]?.quota.minimumRemainingPercent).toBe(10)
  expect(filtered.recommendation?.accountID).toBe("b")
  expect(filtered.accounts[0]?.quota.snapshots).toHaveLength(2)
  const unfiltered = await createAccountUsageReport({ accounts: [account("a")], store: store(quotas), now })
  expect(unfiltered.accounts[0]?.quota.snapshots).toHaveLength(1)
  expect(unfiltered.accounts[0]?.quota.minimumRemainingPercent).toBe(80)
  expect(unfiltered.recommendation?.modelID).toBeNull()
})

test("live refresh completes before reading, and failed refreshes do not recommend cached readings", async () => {
  const quotas: Awaited<ReturnType<Store["latestQuota"]>> = []
  const report = await createAccountUsageReport({
    accounts: [account("a"), account("b")],
    store: store(quotas),
    refreshQuotas: async () => {
      quotas.push(snapshot("a", 10), snapshot("b", 0))
      return [
        { accountID: "a", ok: true },
        { accountID: "b", ok: false },
      ]
    },
    now,
  })
  expect(report.accounts[0]?.quota.refreshStatus).toBe("updated")
  expect(report.accounts[1]?.quota.refreshStatus).toBe("failed")
  expect(report.accounts[1]?.reasons).toContain("quota_refresh_failed")
  expect(report.recommendation?.accountID).toBe("a")
  const failure = await createAccountUsageReport({
    accounts: [account("a")],
    store: store(quotas),
    refreshQuotas: async () => {
      throw new Error("access_token=NEVER-RETURN-THIS")
    },
    now,
  })
  expect(failure.recommendation).toBeNull()
  expect(JSON.stringify(failure)).not.toContain("NEVER-RETURN-THIS")
})

test("refresh can be disabled and tie-breaking is stable regardless of account order", async () => {
  let calls = 0
  const report = await createAccountUsageReport({
    accounts: [account("b"), account("a")],
    store: store([snapshot("a", 20), snapshot("b", 20)]),
    input: { refresh: false, days: 30 },
    refreshQuotas: async () => {
      calls += 1
      return []
    },
    now,
  })
  expect(calls).toBe(0)
  expect(report.recommendation?.accountID).toBe("a")
  expect(report.usagePeriod.from).toBe(new Date(now - 30 * 86_400_000).toISOString())
  expect(report.accounts[0]?.quota.refreshStatus).toBe("not_requested")
})

test("malformed quota data remains unknown and input periods are bounded", async () => {
  const report = await createAccountUsageReport({
    accounts: [account("future"), account("nan")],
    store: store([snapshot("future", 0, { ts: now + 1 }), snapshot("nan", NaN, { ts: NaN })]),
    now,
  })
  expect(report.recommendation).toBeNull()
  expect(report.accounts[0]?.quota.snapshots[0]?.observedAt).toBeNull()
  expect(report.accounts[1]?.quota.snapshots[0]?.windows[0]?.remainingPercent).toBeNull()
  await Promise.all(
    [0, 366, 1.5, NaN].map((days) =>
      expect(createAccountUsageReport({ accounts: [], store: store([]), input: { days }, now })).rejects.toThrow(
        "days must be an integer",
      ),
    ),
  )
  await expect(
    createAccountUsageReport({ accounts: [], store: store([]), input: { model: " " }, now }),
  ).rejects.toThrow("model must be a non-empty")
})

test("an omitted refresh result cannot turn cached data into a successful on-demand check", async () => {
  const report = await createAccountUsageReport({
    accounts: [account("a")],
    store: store([snapshot("a", 0)]),
    refreshQuotas: async () => [],
    now,
  })
  expect(report.accounts[0]?.quota.refreshStatus).toBe("not_refreshed")
  expect(report.accounts[0]?.reasons).toEqual(["quota_not_refreshed"])
  expect(report.recommendation).toBeNull()
})

test("invalid reset timestamps do not crash a report, and usage breaks equal-headroom ties", async () => {
  const report = await createAccountUsageReport({
    accounts: [account("a"), account("b")],
    store: store(
      [snapshot("a", 30, { windows: [{ name: "primary", usedPercent: 30, resetsAt: 1e30 }] }), snapshot("b", 30)],
      [
        { accountID: "a", requests: 8, costKnown: 1, costUsd: 0.3 },
        { accountID: "b", requests: 2 },
      ],
    ),
    input: { refresh: false },
    now,
  })
  expect(report.accounts[0]?.quota.snapshots[0]?.windows[0]?.resetsAt).toBeNull()
  expect(report.accounts[0]?.usage.estimatedCostUsd).toBe(0.3)
  expect(report.recommendation?.accountID).toBe("b")
})
