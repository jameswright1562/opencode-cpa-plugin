import { batch, createSignal, onCleanup, onMount } from "solid-js"

import {
  DEFAULT_PREFERENCES,
  parsePreferences,
  type CpaPreferences,
  type PreferencesController,
  type PreferencesSource,
  type PreferencesPatch,
} from "./preferences"

export function usePreferences(source: PreferencesSource): PreferencesController {
  const [value, setValue] = createSignal<CpaPreferences>(structuredClone(DEFAULT_PREFERENCES))

  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string>()

  let disposed = false
  let latestRequest = 0

  async function reload(): Promise<boolean> {
    if (disposed) return false

    const request = ++latestRequest
    setLoading(true)

    try {
      const response = await source.get()
      const next = parsePreferences(response)

      // Ignore a response if the view was removed or a newer
      // preferences request has already started.
      if (disposed || request !== latestRequest) return false

      setValue(next)
      setError(undefined)

      return true
    } catch {
      if (!disposed && request === latestRequest) {
        setError("Could not load preferences. Try again.")
      }

      // Keep the last successfully loaded preferences.
      return false
    } finally {
      if (!disposed && request === latestRequest) {
        setLoading(false)
      }
    }
  }

  async function update(patch: PreferencesPatch): Promise<boolean> {
    if (disposed || loading() || saving()) return false

    setSaving(true)
    setError(undefined)

    try {
      const saved = parsePreferences(await source.update(patch))

      if (disposed) return false

      // Keep acknowledged saves even if the subsequent read fails.
      latestRequest += 1
      batch(() => {
        setValue(saved)
        setError(undefined)
        setLoading(false)
      })

      // Read back the server's canonical state after saving.
      await reload()
      return true
    } catch {
      if (!disposed) {
        setError("Could not save preferences. Try again.")
      }
      return false
    } finally {
      if (!disposed) {
        setSaving(false)
      }
    }
  }

  async function setQuotaDisplay(quotaDisplay: CpaPreferences["quotaDisplay"]): Promise<void> {
    await update({ quotaDisplay })
  }

  onCleanup(() => {
    disposed = true
    latestRequest += 1
  })

  onMount(() => {
    // Subscribe first so changes are not missed during initial loading.
    const unsubscribe = source.subscribe(() => {
      void reload()
    })

    void reload()

    onCleanup(unsubscribe)
  })

  return {
    value,
    loading,
    saving,
    error,
    reload,
    setQuotaDisplay,
    update,
  }
}
