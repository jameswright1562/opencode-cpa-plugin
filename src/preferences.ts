import { Schema } from "effect"
import { DEFAULT_PREFERENCES } from "./defaultPreferences"

export { DEFAULT_PREFERENCES }

export const RangeSchema = Schema.Literals(["today", "7d", "30d"])
export const QuotaDisplaySchema = Schema.Literals(["used", "remaining"])

const accountPreferences = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  hiddenFromDashboard: Schema.optional(Schema.Boolean),
})
const preferencesFields = {
  range: RangeSchema,
  quotaDisplay: QuotaDisplaySchema,
  compact: Schema.Boolean,
  hideEmails: Schema.Boolean,
  showDisabledAccounts: Schema.Boolean,
  accountSort: Schema.Literals(["original", "name", "quota"]),
  modelList: Schema.Literals(["expanded", "collapsed", "hidden"]),
  refreshIntervalSeconds: Schema.Literals([0, 30, 60, 300]),
  warningPercent: Schema.Finite,
  criticalPercent: Schema.Finite,
  accounts: Schema.Record(Schema.String, accountPreferences),
}
export const PreferencesSchema = Schema.Struct(preferencesFields)
export const PreferencePatchSchema = Schema.Struct({
  range: Schema.optional(preferencesFields.range),
  quotaDisplay: Schema.optional(preferencesFields.quotaDisplay),
  compact: Schema.optional(preferencesFields.compact),
  hideEmails: Schema.optional(preferencesFields.hideEmails),
  showDisabledAccounts: Schema.optional(preferencesFields.showDisabledAccounts),
  accountSort: Schema.optional(preferencesFields.accountSort),
  modelList: Schema.optional(preferencesFields.modelList),
  refreshIntervalSeconds: Schema.optional(preferencesFields.refreshIntervalSeconds),
  warningPercent: Schema.optional(preferencesFields.warningPercent),
  criticalPercent: Schema.optional(preferencesFields.criticalPercent),
  accounts: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        displayName: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
        hiddenFromDashboard: accountPreferences.fields.hiddenFromDashboard,
      }),
    ),
  ),
})

export type CpaPreferences = typeof PreferencesSchema.Type
export type PreferencesPatch = typeof PreferencePatchSchema.Type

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
