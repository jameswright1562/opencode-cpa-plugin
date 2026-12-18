import { expect, test } from "bun:test"
import { openTuiSettings } from "../src/tuiSettings"
import {
  DEFAULT_PREFERENCES,
  mergePreferences,
  type PreferencesPatch,
  type PreferencesSource,
} from "../src/preferences"
import type { Plugin } from "@opencode/plugin/tui"

const accounts = async () => [{ id: "one", slug: "personal", email: "demo@example.com", planType: "plus", models: [] }]

function setup(selections: unknown[], prompts: (string | undefined)[] = []) {
  const patches: PreferencesPatch[] = []
  const messages: string[] = []
  const source: PreferencesSource = {
    get: async () =>
      mergePreferences(DEFAULT_PREFERENCES, {
        accounts: { one: { displayName: "Personal", hiddenFromDashboard: true } },
      }),
    update: async (patch) => {
      patches.push(patch)
      return mergePreferences(DEFAULT_PREFERENCES, patch)
    },
    setQuotaDisplay: async () => {},
    subscribe: () => () => {},
  }
  const context = {
    ui: {
      dialog: { select: async () => selections.shift(), prompt: async () => prompts.shift() },
      toast: { show: (options: { message: string }) => messages.push(options.message) },
    },
  } as unknown as Pick<Plugin.Context, "ui">
  return { source, context, accounts, patches, messages }
}

test("terminal settings persist a selected quota mode through the shared source", async () => {
  const s = setup(["quotaDisplay", "remaining"])
  await openTuiSettings(s.context, s.source, s.accounts)
  expect(s.patches).toEqual([{ quotaDisplay: "remaining" }])
})

test("cancelling terminal settings never writes a preference", async () => {
  await Promise.all(
    [[undefined], ["quotaDisplay", undefined]].map(async (choices) => {
      const s = setup(choices)
      await openTuiSettings(s.context, s.source, s.accounts)
      expect(s.patches).toEqual([])
    }),
  )
})

test("terminal thresholds validate as one atomic update", async () => {
  const invalid = setup(["thresholds"], ["95", "90"])
  await openTuiSettings(invalid.context, invalid.source, invalid.accounts)
  expect(invalid.patches).toEqual([])
  expect(invalid.messages[0]).toContain("warning < critical")
  const valid = setup(["thresholds"], ["60", "85"])
  await openTuiSettings(valid.context, valid.source, valid.accounts)
  expect(valid.patches).toEqual([{ warningPercent: 60, criticalPercent: 85 }])
})

test("terminal alias updates trim names and reset preserves account overrides", async () => {
  const s = setup(["accounts", "one", "name"], ["  Renamed  "])
  await openTuiSettings(s.context, s.source, s.accounts)
  expect(s.patches).toEqual([{ accounts: { one: { displayName: "Renamed" } } }])
  const reset = setup(["reset"])
  await openTuiSettings(reset.context, reset.source, reset.accounts)
  expect(reset.patches[0]?.accounts?.one).toEqual({ displayName: "Personal", hiddenFromDashboard: true })
})

test("terminal settings catch failed saves without exposing server errors", async () => {
  const s = setup(["compact", true])
  s.source.update = async () => {
    throw new Error("private detail")
  }
  await openTuiSettings(s.context, s.source, s.accounts)
  expect(s.messages).toEqual(["Could not load or save settings. Check the connection and try again."])
})

test("show recent logs prints plain text", async () => {
  const alerts: string[] = []
  const source: PreferencesSource = {
    get: async () => DEFAULT_PREFERENCES,
    update: async () => DEFAULT_PREFERENCES,
    setQuotaDisplay: async () => {},
    subscribe: () => () => {},
  }
  const context = {
    ui: {
      dialog: {
        select: async () => "logs",
        prompt: async () => undefined,
        alert: async (options: { message: string }) => {
          alerts.push(options.message)
        },
      },
      toast: { show: () => undefined },
    },
  } as unknown as Pick<Plugin.Context, "ui">
  await openTuiSettings(context, source, accounts, undefined, async () => [
    { timestamp: 0, level: "error", message: "Quota check for same@example.test: error" },
  ])
  expect(alerts[0]).toContain("Quota check for same@example.test: error")
  expect(alerts[0]).not.toContain("private-access")
})

test("the native terminal renderer displays the configured shared summary", async () => {
  const { createTestRenderer } = await import("@opentui/core/testing")
  const { TextRenderable } = await import("@opentui/core")
  const { formatTuiSummary } = await import("../src/tuiSummary")
  const terminal = await createTestRenderer({ width: 80, height: 14 })
  try {
    const content = formatTuiSummary({
      accounts: await accounts(),
      quotas: { one: { key: "quota/latest/one/", ts: 100, windows: [{ name: "primary", usedPercent: 24 }] } },
      loading: false,
      errors: [],
      preferences: mergePreferences(DEFAULT_PREFERENCES, { quotaDisplay: "remaining", hideEmails: true }),
      now: 100,
    })
    terminal.renderer.root.add(new TextRenderable(terminal.renderer, { content }))
    await terminal.renderOnce()
    const frame = terminal.captureCharFrame()
    expect(frame).toContain("personal")
    expect(frame).toContain("76% remaining")
    expect(frame).not.toContain("demo@example.com")
  } finally {
    terminal.renderer.destroy()
  }
})
