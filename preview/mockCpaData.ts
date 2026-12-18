import type { CpaAccount, CpaDataSource, QuotaSnapshot } from "../src/cpaData"

export const scenarios = {
  healthy: "Healthy accounts",
  dense: "Many models / large totals",
  empty: "No accounts",
  exhausted: "Quota exhausted",
  offline: "Server unreachable",
  slow: "Slow loading",
  refreshError: "Refresh fails",
  quotaError: "Quota unavailable",
  unknownQuota: "Unknown quota values",
}

export type Scenario = keyof typeof scenarios

export function createMockLoader(scenario: Scenario): CpaDataSource {
  const now = Date.now()
  const accounts: CpaAccount[] = [
    {
      id: "demo-personal",
      slug: "personal",
      email: "personal@example.com",
      planType: "plus",
      models: ["gpt-6", "gpt-6-mini"],
    },
    {
      id: "demo-work",
      slug: "work",
      email: "work@example.com",
      planType: "pro",
      models: ["gpt-6", "gpt-6-mini", "gpt-6-codex"],
      ...(scenario === "exhausted" ? { disabled: "Quota exhausted" } : {}),
    },
  ]
  if (scenario === "dense") {
    for (const account of accounts) {
      account.models = [
        "gpt-6.3-astra",
        "gpt-6.2-sol",
        "gpt-6.2-astra",
        "gpt-6.1-terra",
        "gpt-6.1-sol",
        "gpt-6-astra",
        "gpt-6-sol",
        "gpt-6-luna",
        "gpt-5.6-luna",
      ]
    }
    accounts.push({
      ...accounts.at(0)!,
      id: "demo-team",
      slug: "team-development-account",
      email: "team-development-account@example.com",
    })
  }
  const quota: QuotaSnapshot[] = accounts.map((account, index) => ({
    key: `quota/latest/${account.id}/`,
    ts: now,
    planType: account.planType,
    windows: [
      {
        name: "primary",
        usedPercent: scenario === "unknownQuota" ? undefined : scenario === "exhausted" ? 100 : [24, 67, 85][index],
        resetsAt: now + (index + 1) * 3_600_000,
      },
      {
        name: "secondary",
        usedPercent: scenario === "unknownQuota" ? undefined : scenario === "exhausted" ? 100 : [42, 18, 24][index],
        resetsAt: now + (index + 2) * 86_400_000,
      },
    ],
  }))

  async function respond<T>(value: T): Promise<T> {
    if (scenario === "slow") await new Promise((resolve) => setTimeout(resolve, 2000))
    if (scenario === "offline") throw new Error("Preview: simulated offline server")
    return value
  }

  return {
    accounts: () => respond(scenario === "empty" ? [] : accounts),
    overview: (range = "7d") =>
      respond({
        total:
          scenario === "empty"
            ? { requests: 0, totalTokens: 0, failed: 0 }
            : {
                requests: scenario === "dense" ? 30 : range === "today" ? 30 : range === "30d" ? 548 : 128,
                totalTokens:
                  scenario === "dense"
                    ? 4_552_871
                    : range === "today"
                      ? 125_000
                      : range === "30d"
                        ? 4_552_871
                        : 482_600,
                failed: scenario === "exhausted" ? 12 : range === "today" ? 1 : 2,
              },
      }),
    quota: () =>
      scenario === "quotaError"
        ? Promise.reject(new Error("Preview: quota unavailable"))
        : respond(
            scenario === "empty"
              ? []
              : quota.map((snapshot) => ({ ...snapshot, windows: snapshot.windows.map((window) => ({ ...window })) })),
          ),
    refreshAccount: async (accountID) => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (scenario === "refreshError") throw new Error("Preview: account refresh failed")
      const snapshot = quota.find((row) => row.key === `quota/latest/${accountID}/`)
      if (snapshot) {
        snapshot.ts = Date.now()
        for (const window of snapshot.windows) {
          window.usedPercent = scenario === "unknownQuota" ? undefined : Math.min(100, (window.usedPercent ?? 0) + 1)
        }
      }
      return respond(undefined)
    },
  }
}
