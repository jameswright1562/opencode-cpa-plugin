import { expect, test } from "bun:test"
import { DEFAULT_PREFERENCES, parsePreferences } from "../src/preferences"
import { createPreviewPreferencesSource, PREVIEW_PREFERENCES_KEY } from "../preview/previewPreferences"

function environment() {
  const values = new Map<string, string>()
  return {
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
    },
    events: new EventTarget(),
  }
}

function storageEvent(key: string | null) {
  return Object.assign(new Event("storage"), { key })
}

test("preview defaults are isolated from the shared default object", async () => {
  const source = createPreviewPreferencesSource(environment())
  const preferences = parsePreferences(await source.get())
  Object.assign(preferences.accounts, { demo: { displayName: "Test" } })
  expect(parsePreferences(await source.get()).accounts).toEqual({})
  expect(DEFAULT_PREFERENCES.accounts).toEqual({})
})

test("quota display persists into a new preview adapter without losing other settings", async () => {
  const env = environment()
  env.storage.setItem(PREVIEW_PREFERENCES_KEY, JSON.stringify({ ...DEFAULT_PREFERENCES, compact: true, range: "30d" }))
  await createPreviewPreferencesSource(env).setQuotaDisplay("remaining")
  const saved = parsePreferences(await createPreviewPreferencesSource(env).get())
  expect(saved.quotaDisplay).toBe("remaining")
  expect(saved.compact).toBe(true)
  expect(saved.range).toBe("30d")
})

test("older preview values receive defaults for missing fields", async () => {
  const env = environment()
  env.storage.setItem(PREVIEW_PREFERENCES_KEY, JSON.stringify({ range: "today" }))
  expect(await createPreviewPreferencesSource(env).get()).toEqual({ ...DEFAULT_PREFERENCES, range: "today" })
})

test("malformed or invalid saved preview data recovers without overwriting storage", async () => {
  await Promise.all(
    ["bad json", "null", "[]", JSON.stringify({ ...DEFAULT_PREFERENCES, quotaDisplay: "bad" })].map(async (value) => {
      const env = environment()
      const source = createPreviewPreferencesSource(env)
      env.storage.setItem(PREVIEW_PREFERENCES_KEY, value)
      expect(await source.get()).toEqual(DEFAULT_PREFERENCES)
      expect(env.storage.getItem(PREVIEW_PREFERENCES_KEY)).toBe(value)
    }),
  )
})

test("preview subscriptions handle same-tab writes, other-tab changes, and cleanup", async () => {
  const env = environment()
  const first = createPreviewPreferencesSource(env)
  const second = createPreviewPreferencesSource(env)
  let changes = 0
  const unsubscribe = second.subscribe(() => {
    changes += 1
  })
  await first.setQuotaDisplay("remaining")
  expect(changes).toBe(1)
  expect(parsePreferences(await second.get()).quotaDisplay).toBe("remaining")

  env.events.dispatchEvent(storageEvent("some-other-key"))
  expect(changes).toBe(1)
  env.events.dispatchEvent(storageEvent(PREVIEW_PREFERENCES_KEY))
  env.events.dispatchEvent(storageEvent(null))
  expect(changes).toBe(3)

  unsubscribe()
  await first.setQuotaDisplay("used")
  env.events.dispatchEvent(storageEvent(PREVIEW_PREFERENCES_KEY))
  expect(changes).toBe(3)
})

test("failed storage reads and writes reject so the controller can show errors", async () => {
  const env = environment()
  const readFailure = createPreviewPreferencesSource({
    ...env,
    storage: {
      ...env.storage,
      getItem: () => {
        throw new Error("Storage unavailable")
      },
    },
  })
  await expect(readFailure.get()).rejects.toThrow("Storage unavailable")

  const writeFailure = createPreviewPreferencesSource({
    ...env,
    storage: {
      ...env.storage,
      setItem: () => {
        throw new Error("Storage full")
      },
    },
  })
  let changes = 0
  writeFailure.subscribe(() => {
    changes += 1
  })
  await expect(writeFailure.setQuotaDisplay("remaining")).rejects.toThrow("Storage full")
  expect(changes).toBe(0)
})
