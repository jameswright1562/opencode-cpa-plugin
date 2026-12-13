import { batch, createSignal, onCleanup, onMount } from "solid-js"
import { quotasByAccount } from "./quota"
import type { CpaAccount, CpaDataSource, QuotaSnapshot, UsageTotals } from "./types"

export function useCpaData(source: CpaDataSource, options: { includeUsage?: boolean } = {}) {
  const [accounts, setAccounts] = createSignal<CpaAccount[]>([])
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
  let pending: Promise<boolean> | undefined

  async function load(): Promise<boolean> {
    setReloading(true)
    try {
      const [accountResult, quotaResult, usageResult] = await Promise.allSettled([
        source.accounts(),
        source.quota(),
        options.includeUsage ? source.overview() : Promise.resolve(undefined),
      ])
      if (disposed) return false
      const problems: string[] = []
      batch(() => {
        setAccountLoadFailed(accountResult.status === "rejected")
        setUsageLoadFailed(usageResult.status === "rejected")
        if (accountResult.status === "fulfilled") setAccounts(accountResult.value)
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
      if (!disposed) {
        setLoading(false)
        setReloading(false)
      }
    }
  }

  function reload(): Promise<boolean> {
    if (disposed) return Promise.resolve(false)
    if (!pending)
      pending = load().finally(() => {
        pending = undefined
      })
    return pending
  }

  async function refreshAccount(account: CpaAccount): Promise<void> {
    if (disposed || refreshing()[account.id]) return
    setRefreshing((value) => ({ ...value, [account.id]: true }))
    setAccountErrors((value) => ({ ...value, [account.id]: "" }))
    setAccountStatus((value) => ({ ...value, [account.id]: "" }))
    try {
      await source.refreshAccount(account.id)
      // A poll started before the refresh may still hold old data. Wait for it, then fetch again.
      await pending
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
    void reload()
    const timer = setInterval(() => void reload(), 30_000)
    const unsubscribe = source.subscribe?.(() => void reload())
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
    refreshAccount,
  }
}
