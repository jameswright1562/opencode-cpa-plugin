import { expect, test } from "bun:test"
import { accountDisplayName, visibleAccounts } from "../src/accountPreferences"
import { DEFAULT_PREFERENCES, mergePreferences } from "../src/preferences"
import { displayedQuotaPercent } from "../src/quotaDisplay"
import { resetExpiryLines, resetsLabel } from "../src/quota"
import { formatTuiSummary } from "../src/tuiSummary"
import type { CpaAccount, QuotaSnapshot } from "../src/cpaData"

const accounts: CpaAccount[] = [
  { id: "a", slug: "personal", email: "personal@example.com", planType: "plus", models: ["model-one", "model-two"] },
  { id: "b", slug: "work", email: "work@example.com", planType: "plus", models: [] },
  { id: "c", slug: "disabled", email: "disabled@example.com", planType: "plus", models: [], disabled: "disabled" },
]
const quotas: Record<string, QuotaSnapshot> = {
  a: {
    key: "quota/latest/a/",
    ts: 1,
    windows: [
      { name: "primary", usedPercent: 85 },
      { name: "secondary", usedPercent: 40 },
    ],
  },
  b: { key: "quota/latest/b/", ts: 1, windows: [{ name: "primary", usedPercent: 20 }] },
}

test("hidden and disabled accounts remain accessible in settings but can be hidden from dashboards", () => {
  const prefs = mergePreferences(DEFAULT_PREFERENCES, {
    showDisabledAccounts: false,
    accounts: { a: { hiddenFromDashboard: true } },
  })
  expect(visibleAccounts(accounts, prefs, quotas).map((a) => a.id)).toEqual(["b"])
  expect(visibleAccounts(accounts, prefs, quotas, true)).toHaveLength(3)
  expect(accounts).toHaveLength(3)
})

test("sorting uses account aliases and the most-used quota window without mutating input", () => {
  const prefs = mergePreferences(DEFAULT_PREFERENCES, {
    accounts: { a: { displayName: "Alpha" }, b: { displayName: "Zulu" } },
    accountSort: "name",
  })
  expect(accountDisplayName(accounts[0]!, prefs)).toBe("Alpha")
  expect(visibleAccounts(accounts, prefs, quotas)[0]?.id).toBe("a")
  expect(visibleAccounts(accounts, { ...prefs, accountSort: "quota" }, quotas).map((a) => a.id)).toEqual([
    "b",
    "a",
    "c",
  ])
  expect(accounts.map((a) => a.id)).toEqual(["a", "b", "c"])
})

test("quota conversion keeps unknown values unknown and clamps actual percentages", () => {
  expect(displayedQuotaPercent(24, "used")).toBe(24)
  expect(displayedQuotaPercent(24, "remaining")).toBe(76)
  expect(displayedQuotaPercent(150, "remaining")).toBe(0)
  expect(displayedQuotaPercent(undefined, "remaining")).toBeUndefined()
  expect(displayedQuotaPercent(NaN, "used")).toBeUndefined()
})

test("terminal summary applies the same privacy, quota, alias, model and threshold preferences", () => {
  const preferences = mergePreferences(DEFAULT_PREFERENCES, {
    quotaDisplay: "remaining",
    hideEmails: true,
    modelList: "hidden",
    range: "30d",
    accounts: { a: { displayName: "My account" }, c: { hiddenFromDashboard: true } },
    warningPercent: 60,
    criticalPercent: 80,
  })
  const text = formatTuiSummary({
    accounts,
    quotas,
    total: { requests: 3, totalTokens: 200, failed: 1 },
    loading: false,
    errors: [],
    preferences,
    now: 100,
  })
  expect(text).toContain("My account")
  expect(text).toContain("15% remaining [critical]")
  expect(text).toContain("Last 30 days: 3 requests")
  expect(text).toContain("2 shown of 3")
  expect(text).not.toContain("@")
  expect(text).not.toContain("Models:")
  expect(text).not.toContain("DISABLED")
})

test("terminal partial failures and unknown quotas never fabricate zero usage", () => {
  const text = formatTuiSummary({
    accounts,
    quotas: {},
    loading: false,
    errors: ["Quota data unavailable"],
    preferences: DEFAULT_PREFERENCES,
    now: 100,
  })
  expect(text).toContain("some data is unavailable")
  expect(text).toContain("Quota unavailable")
  expect(text).toContain("unavailable requests")
  expect(text).not.toContain("0%")
})

test("reset counts read as a plain label, and the terminal summary shows them", () => {
  expect(resetsLabel(undefined)).toBeUndefined()
  expect(resetsLabel(-1)).toBeUndefined()
  expect(resetsLabel(0)).toBe("0 resets available")
  expect(resetsLabel(1)).toBe("1 reset available")
  expect(resetsLabel(3)).toBe("3 resets available")
  const text = formatTuiSummary({
    accounts,
    quotas: { ...quotas, a: { ...quotas.a!, availableResets: 2 } },
    loading: false,
    errors: [],
    preferences: DEFAULT_PREFERENCES,
    now: 100,
  })
  expect(text).toContain("2 resets available")
  expect(text.match(/resets available/g)).toHaveLength(1)
})

test("reset expiry lines list the soonest first, and skip credits with no known expiry", () => {
  const now = 1_000_000
  expect(
    resetExpiryLines(
      [
        { title: "Weekly", expiresAt: now + 3 * 60 * 60_000 + 5 * 60_000 },
        { noExpiry: true },
        {},
        { expiresAt: now - 1 },
      ],
      now,
    ),
  ).toEqual(["Weekly · Expires in 3h 5m", "No expiry", "Expired"])
  expect(resetExpiryLines(undefined, now)).toEqual([])
})
