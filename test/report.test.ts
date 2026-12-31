import { expect, test } from "bun:test"
import { DEFAULT_PREFERENCES } from "../src/defaultPreferences"
import { formatAgentReport } from "../src/report"

const now = Date.parse("2026-12-31T12:00:00Z")
const accounts = [
  { id: "one", slug: "work", email: "work@example.test", planType: "plus", models: ["gpt-a", "gpt-b"] },
  { id: "two", slug: "home", email: "home@example.test", planType: "plus", models: ["gpt-a"] },
]
const snapshots = [
  {
    key: "quota/latest/one/",
    ts: now - 60_000,
    windows: [
      { name: "primary", usedPercent: 91, resetsAt: now + 3_600_000 },
      { name: "secondary", usedPercent: 40, resetsAt: now + 86_400_000 },
    ],
  },
]

const report = (request = "") =>
  formatAgentReport({
    accounts,
    snapshots,
    total: { requests: 12, totalTokens: 3_400_000, failed: 1 },
    byAccount: [
      { accountID: "one", requests: 12, inputTokens: 3_000_000, cachedTokens: 2_850_000, outputTokens: 40_000 },
      { accountID: "gone", requests: 2, inputTokens: 1_000, cachedTokens: 0, outputTokens: 10 },
      { accountID: "two", requests: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 },
    ],
    preferences: { ...DEFAULT_PREFERENCES, hideEmails: false, modelList: "expanded" },
    refreshed: true,
    request,
    now,
  })

test("the report carries quotas and per-account usage without emails or model lists", () => {
  const text = report()
  expect(text).toContain("Quotas were checked just now.")
  expect(text).toContain("work (plus)")
  expect(text).toContain("[critical]")
  expect(text).toContain("work: 12 requests · 3M input (95% cached) · 40K output")
  expect(text).toContain("removed account: 2 requests")
  expect(text).not.toContain("home: 0 requests")
  expect(text).not.toContain("@example.test")
  expect(text).not.toContain("gpt-a, gpt-b")
})

test("the user's extra words follow the summary instruction", () => {
  expect(report("  which one for a long refactor?  ").endsWith("Also: which one for a long refactor?")).toBe(true)
  expect(report().endsWith("the next resets.")).toBe(true)
})
