import { batch, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { quotasByAccount } from "./quota"
import type { CpaAccount, CpaDataSource, QuotaSnapshot, UsageTotals } from "./cpaData"
import type { CpaPreferences } from "./preferences"

export function useCpaData(
  source: CpaDataSource,
  options: {
    includeUsage?: boolean
    preferences?: () => Pick<CpaPreferences, "range" | "refreshIntervalSeconds">
  } = {},
) {
  const [accountRows, setAccountRows] = createStore<CpaAccount[]>([])
  const accounts = () => accountRows
  const [quotas, setQuotas] = createSignal<Record<string, QuotaSnapshot>>({})
  const [total, setTotal] = createSignal<UsageTotals>()
  const [loading, setLoading] = createSignal(true)
  const [reloading, setReloading] = createSignal(false)
  const [errors, setErrors] = createSignal<string[]>([])
  const [accountLoadFailed, setAccountLoadFailed] = createSignal(false)
  const [usageLoadFailed, setUsageLoadFailed] = createSignal(false)
  const [updatedAt, setUpdatedAt] = createSignal<number>()
  const [refreshing, setRefreshing] = createSignal<Record<string, boolean>>({})
  const [accountErrors, setAccountErrors] = createSignal<Record<string, string>>({})
  const [accountStatus, setAccountStatus] = createSignal<Record<string, string>>({})
  let disposed = false
  let pending: { range: CpaPreferences["range"]; promise: Promise<boolean> } | undefined
  let latestRequest = 0
  let lastRange: CpaPreferences["range"] | undefined
  const period = () => options.preferences?.().range ?? "7d"

  async function load(range: CpaPreferences["range"], request: number): Promise<boolean> {
    setReloading(true)
    try {
      const [accountResult, quotaResult, usageResult] = await Promise.allSettled([
        source.accounts(),
        source.quota(),
        options.includeUsage ? source.overview(range) : Promise.resolve(undefined),
      ])
      if (disposed || request !== latestRequest || range !== period()) return false
      const problems: string[] = []
      batch(() => {
        setAccountLoadFailed(accountResult.status === "rejected")
        setUsageLoadFailed(usageResult.status === "rejected")
        if (accountResult.status === "fulfilled") setAccountRows(reconcile(accountResult.value, { key: "id" }))
        else problems.push("Accounts could not be loaded. Check that the CPA server is running, then retry.")
        if (quotaResult.status === "fulfilled") setQuotas(quotasByAccount(quotaResult.value))
        else problems.push("Quota data could not be updated. Any previously loaded quotas are still shown.")
        if (usageResult.status === "fulfilled") setTotal(usageResult.value?.total)
        else problems.push("Usage totals could not be updated.")
        setErrors(problems)
        if (!problems.length) setUpdatedAt(Date.now())
      })
      return problems.length === 0
    } finally {
      if (!disposed && request === latestRequest) {
        setLoading(false)
        setReloading(false)
      }
    }
  }

  function reload(): Promise<boolean> {
    if (disposed) return Promise.resolve(false)
    const range = period()
    if (pending?.range === range) return pending.promise
    if (lastRange !== range) setTotal(undefined)
    lastRange = range
    const promise = load(range, ++latestRequest).finally(() => {
      if (pending?.promise === promise) pending = undefined
    })
    pending = { range, promise }
    return promise
  }

  function invalidate(): Promise<boolean> {
    // An account mutation can arrive while an older poll is in flight. Fetch again
    // after that response instead of losing the event through reload coalescing.
    return pending ? pending.promise.then(() => reload()) : reload()
  }

  async function refreshAccount(account: CpaAccount): Promise<void> {
    if (disposed || refreshing()[account.id]) return
    setRefreshing((value) => ({ ...value, [account.id]: true }))
    setAccountErrors((value) => ({ ...value, [account.id]: "" }))
    setAccountStatus((value) => ({ ...value, [account.id]: "" }))
    try {
      await source.refreshAccount(account.id)
      // A poll started before the refresh may still hold old data. Wait for it, then fetch again.
      await pending?.promise
      if (disposed) return
      const loaded = await reload()
      if (disposed) return
      if (loaded) setAccountStatus((value) => ({ ...value, [account.id]: "Account refreshed." }))
      else
        setAccountErrors((value) => ({
          ...value,
          [account.id]: "Account refreshed, but the latest data could not be loaded. Retry loading the data.",
        }))
    } catch {
      if (!disposed)
        setAccountErrors((value) => ({
          ...value,
          [account.id]: "Could not refresh this account. Check the connection and try again.",
        }))
    } finally {
      if (!disposed) setRefreshing((value) => ({ ...value, [account.id]: false }))
    }
  }

  onCleanup(() => {
    disposed = true
  })
  onMount(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    let previousRange: string | undefined
    let previousInterval: number | undefined
    createEffect(() => {
      const range = period()
      const seconds = options.preferences?.().refreshIntervalSeconds ?? 30
      if (range === previousRange && seconds === previousInterval) return
      clearInterval(timer)
      const changedRange = range !== previousRange
      previousRange = range
      previousInterval = seconds
      if (changedRange) void reload()
      if (seconds > 0) timer = setInterval(() => void reload(), seconds * 1000)
    })
    const unsubscribe = source.subscribe?.(() => void invalidate())
    onCleanup(() => {
      clearInterval(timer)
      unsubscribe?.()
    })
  })

  return {
    accounts,
    quotas,
    total,
    loading,
    reloading,
    errors,
    accountLoadFailed,
    usageLoadFailed,
    updatedAt,
    refreshing,
    accountErrors,
    accountStatus,
    reload,
    invalidate,
    refreshAccount,
  }
}
