import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createPreferenceStore } from "../src/preferenceStore"
import { DEFAULT_PREFERENCES, mergePreferences, type PreferencesSource } from "../src/preferences"
import { usePreferences } from "../src/usePreferences"

test("preference patches preserve unrelated values and deep-merge account overrides", () => {
  const initial = mergePreferences(DEFAULT_PREFERENCES, {
    accounts: { one: { displayName: "  Personal  " } },
    compact: true,
  })
  const next = mergePreferences(initial, { accounts: { one: { hiddenFromDashboard: true } } })
  expect(next.accounts.one).toEqual({ displayName: "Personal", hiddenFromDashboard: true })
  expect(next.compact).toBe(true)
  expect(initial.accounts.one?.hiddenFromDashboard).toBeUndefined()
  expect(DEFAULT_PREFERENCES.accounts).toEqual({})
})

test("the shared boundary rejects unknown fields, invalid values and unsafe account keys", () => {
  for (const patch of [
    null,
    [],
    { typo: true },
    { range: "year" },
    { warningPercent: 95, criticalPercent: 90 },
    { warningPercent: NaN },
    { accounts: { one: { disabled: true } } },
    { accounts: { one: { displayName: "x".repeat(81) } } },
    JSON.parse('{"accounts":{"__proto__":{"displayName":"bad"}}}'),
  ]) {
    expect(() => mergePreferences(DEFAULT_PREFERENCES, patch)).toThrow()
  }
})

test("server writes serialize updates, reject invalid patches without writing, and recover after failure", async () => {
  let stored: unknown
  let fail = false
  let writes = 0
  const store = createPreferenceStore({
    get: async () => structuredClone(stored),
    set: async (_key, value) => {
      if (fail) throw new Error("disk unavailable")
      writes++
      stored = structuredClone(value)
    },
  })
  await Promise.all([store.update({ compact: true }), store.update({ quotaDisplay: "remaining" })])
  expect(await store.get()).toMatchObject({ compact: true, quotaDisplay: "remaining" })
  await expect(store.update({ warningPercent: 100 })).rejects.toThrow()
  expect(writes).toBe(2)
  fail = true
  await expect(store.update({ compact: false })).rejects.toThrow()
  fail = false
  await store.update({ hideEmails: true })
  expect(await store.get()).toMatchObject({ compact: true, hideEmails: true })
})

test("old stored preferences receive new defaults and returned defaults are isolated", async () => {
  let saved: unknown = { quotaDisplay: "remaining" }
  const store = createPreferenceStore({ get: async () => saved, set: async () => {} })
  expect(await store.get()).toMatchObject({ quotaDisplay: "remaining", hideEmails: false, modelList: "collapsed" })
  saved = { warningPercent: 99, criticalPercent: 90 }
  const first = await store.get()
  Object.assign(first.accounts, { one: { displayName: "mutation" } })
  expect((await store.get()).accounts).toEqual({})
})

function controller(source: Partial<PreferencesSource>) {
  return createRoot((dispose) => ({
    preferences: usePreferences({
      get: async () => structuredClone(DEFAULT_PREFERENCES),
      update: async (patch) => mergePreferences(DEFAULT_PREFERENCES, patch),
      setQuotaDisplay: async () => {},
      subscribe: () => () => {},
      ...source,
    }),
    dispose,
  }))
}

test("acknowledged saves remain visible if the canonical follow-up read fails", async () => {
  let reads = 0
  const { preferences, dispose } = controller({
    get: async () => {
      if (++reads > 1) throw new Error("offline")
      return structuredClone(DEFAULT_PREFERENCES)
    },
  })
  try {
    await preferences.reload()
    expect(await preferences.update({ quotaDisplay: "remaining" })).toBe(true)
    expect(preferences.value().quotaDisplay).toBe("remaining")
    expect(preferences.error()).toContain("Could not load")
    expect(preferences.saving()).toBe(false)
  } finally {
    dispose()
  }
})

test("failed saves preserve the last good preferences without exposing server details", async () => {
  const { preferences, dispose } = controller({
    update: async () => {
      throw new Error("private server detail")
    },
  })
  try {
    await preferences.reload()
    expect(await preferences.update({ compact: true })).toBe(false)
    expect(preferences.value().compact).toBe(false)
    expect(preferences.error()).toBe("Could not save preferences. Try again.")
    expect(preferences.saving()).toBe(false)
  } finally {
    dispose()
  }
})

test("stale preference reads and disposed responses cannot replace newer state", async () => {
  let resolveOld!: (value: unknown) => void
  let reads = 0
  const { preferences, dispose } = controller({
    get: () =>
      ++reads === 1
        ? new Promise((resolve) => {
            resolveOld = resolve
          })
        : Promise.resolve({ ...DEFAULT_PREFERENCES, compact: true }),
  })
  const old = preferences.reload()
  await preferences.reload()
  resolveOld(DEFAULT_PREFERENCES)
  expect(await old).toBe(false)
  expect(preferences.value().compact).toBe(true)
  dispose()
  expect(await preferences.update({ compact: false })).toBe(false)
})
