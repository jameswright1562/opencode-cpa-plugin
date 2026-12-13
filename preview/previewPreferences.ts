import {
  DEFAULT_PREFERENCES,
  parsePreferences,
  mergePreferences,
  type CpaPreferences,
  type PreferencesSource,
  type PreferencesPatch,
} from "../src/preferences"

export const PREVIEW_PREFERENCES_KEY = "cpa-playground.preferences.v1"
const CHANGE_EVENT = "cpa-playground:preferences-updated"

type PreviewStorage = Pick<Storage, "getItem" | "setItem">

/** Browser-only persistence for the playground. Never reads or writes the real plugin's settings. */
export function createPreviewPreferencesSource(
  options: {
    storage?: PreviewStorage
    events?: EventTarget
  } = {},
): PreferencesSource {
  // Defer localStorage access until a request, so denied storage is handled by usePreferences.
  const storage = options.storage ?? {
    getItem: (key: string) => window.localStorage.getItem(key),
    setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  }
  const events = options.events ?? window

  async function get(): Promise<CpaPreferences> {
    const saved = storage.getItem(PREVIEW_PREFERENCES_KEY)
    const defaults = structuredClone(DEFAULT_PREFERENCES)
    if (saved === null) return defaults

    try {
      const value: unknown = JSON.parse(saved)
      if (!value || typeof value !== "object" || Array.isArray(value)) return defaults
      return parsePreferences({ ...defaults, ...value })
    } catch {
      // Old or malformed preview data should not prevent the playground from rendering.
      return defaults
    }
  }

  async function update(patch: PreferencesPatch) {
    const next = mergePreferences(await get(), patch)
    storage.setItem(PREVIEW_PREFERENCES_KEY, JSON.stringify(next))
    // Native storage events reach other tabs, not the tab performing the write.
    events.dispatchEvent(new Event(CHANGE_EVENT))
    return structuredClone(next)
  }
  return {
    get,
    update,
    setQuotaDisplay: (quotaDisplay) => update({ quotaDisplay }),
    subscribe(onChange) {
      const onStorage = (event: Event) => {
        const change = event as StorageEvent
        if (change.key === PREVIEW_PREFERENCES_KEY || change.key === null) onChange()
      }
      events.addEventListener(CHANGE_EVENT, onChange)
      events.addEventListener("storage", onStorage)
      return () => {
        events.removeEventListener(CHANGE_EVENT, onChange)
        events.removeEventListener("storage", onStorage)
      }
    },
  }
}
