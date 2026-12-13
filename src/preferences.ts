import { Schema } from "effect"

export type CpaPreferences = {
  range: "today" | "7d" | "30d"
  quotaDisplay: "used" | "remaining"
  compact: boolean
  hideEmails: boolean
  showDisabledAccounts: boolean
  accountSort: "original" | "name" | "quota"
  modelList: "expanded" | "collapsed" | "hidden"
  refreshIntervalSeconds: 0 | 30 | 60 | 300
  warningPercent: number
  criticalPercent: number
  accounts: Record<
    string,
    {
      displayName?: string
      hiddenFromDashboard?: boolean
    }
  >
}

export const DEFAULT_PREFERENCES: CpaPreferences = {
  range: "7d",
  quotaDisplay: "used",
  compact: false,
  hideEmails: false,
  showDisabledAccounts: true,
  accountSort: "original",
  modelList: "collapsed",
  refreshIntervalSeconds: 60,
  warningPercent: 80,
  criticalPercent: 90,
  accounts: {},
}

export const PreferencesSchema = Schema.Struct({
  range: Schema.Union([Schema.Literal("today"), Schema.Literal("7d"), Schema.Literal("30d")]),
  quotaDisplay: Schema.Union([Schema.Literal("used"), Schema.Literal("remaining")]),
  compact: Schema.Boolean,
  hideEmails: Schema.Boolean,
  showDisabledAccounts: Schema.Boolean,
  accountSort: Schema.Union([Schema.Literal("original"), Schema.Literal("name"), Schema.Literal("quota")]),
  modelList: Schema.Union([Schema.Literal("expanded"), Schema.Literal("collapsed"), Schema.Literal("hidden")]),
  refreshIntervalSeconds: Schema.Union([
    Schema.Literal(0),
    Schema.Literal(30),
    Schema.Literal(60),
    Schema.Literal(300),
  ]),
  warningPercent: Schema.Number,
  criticalPercent: Schema.Number,
  accounts: Schema.Record(
    Schema.String,
    Schema.Struct({
      displayName: Schema.optional(Schema.String),
      hiddenFromDashboard: Schema.optional(Schema.Boolean),
    }),
  ),
})

export function parsePreferences(value: unknown): CpaPreferences {
  const preferences = Schema.decodeUnknownSync(PreferencesSchema)(value)

  if (
    !Number.isFinite(preferences.warningPercent) ||
    !Number.isFinite(preferences.criticalPercent) ||
    preferences.warningPercent <= 0 ||
    preferences.warningPercent >= preferences.criticalPercent ||
    preferences.criticalPercent > 100
  ) {
    throw new Error("Thresholds must satisfy 0 < warning < critical ≤ 100")
  }

  return preferences
}

export type PreferencesPatch = Partial<CpaPreferences>

/** Strict, shared update boundary for RPC, native clients, and the playground. */
export function mergePreferences(current: CpaPreferences, patch: unknown): CpaPreferences {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Expected a preference update")
  const input = patch as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(DEFAULT_PREFERENCES, key)) throw new Error(`Unknown preference: ${key}`)
  }
  const accounts = { ...current.accounts }
  if (Object.hasOwn(input, "accounts")) {
    if (!input.accounts || typeof input.accounts !== "object" || Array.isArray(input.accounts))
      throw new Error("Invalid account preferences")
    for (const [id, value] of Object.entries(input.accounts)) {
      if (["__proto__", "constructor", "prototype"].includes(id)) throw new Error("Invalid account ID")
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid account preference")
      for (const key of Object.keys(value)) {
        if (key !== "displayName" && key !== "hiddenFromDashboard")
          throw new Error(`Unknown account preference: ${key}`)
      }
      const next = { ...accounts[id], ...value }
      if (typeof next.displayName === "string") next.displayName = next.displayName.trim()
      if (next.displayName !== undefined && (typeof next.displayName !== "string" || next.displayName.length > 80))
        throw new Error("Account names must be at most 80 characters")
      accounts[id] = next
    }
  }
  return parsePreferences({ ...current, ...input, accounts })
}

export type PreferencesSource = {
  get(): Promise<unknown>

  setQuotaDisplay(value: CpaPreferences["quotaDisplay"]): Promise<unknown>
  update(patch: PreferencesPatch): Promise<unknown>

  subscribe(onChange: () => void): () => void
}

export type PreferencesController = {
  value(): CpaPreferences
  loading(): boolean
  saving(): boolean
  error(): string | undefined

  reload(): Promise<boolean>

  setQuotaDisplay(value: CpaPreferences["quotaDisplay"]): Promise<void>
  update(patch: PreferencesPatch): Promise<boolean>
}
