import {
  DEFAULT_PREFERENCES,
  parsePreferences,
  mergePreferences,
  type CpaPreferences,
  type PreferencesPatch,
} from "./preferences"

type Storage = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

const KEY = "preferences"

export function createPreferenceStore(storage: Storage) {
  let writes: Promise<unknown> = Promise.resolve()

  async function get(): Promise<CpaPreferences> {
    const saved = await storage.get(KEY)

    try {
      return parsePreferences({
        ...structuredClone(DEFAULT_PREFERENCES),
        ...(saved && typeof saved === "object" ? saved : {}),
      })
    } catch {
      return structuredClone(DEFAULT_PREFERENCES)
    }
  }

  function update(patch: PreferencesPatch): Promise<CpaPreferences> {
    const write = writes.then(async () => {
      const current = await get()
      const next = mergePreferences(current, patch)

      await storage.set(KEY, next)
      return next
    })

    // A failed write must not block later writes.
    writes = write.then(
      () => undefined,
      () => undefined,
    )

    return write
  }

  return { get, update, setQuotaDisplay: (quotaDisplay: CpaPreferences["quotaDisplay"]) => update({ quotaDisplay }) }
}
