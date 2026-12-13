/** Safe account metadata returned by the CPA RPC. Never contains credentials. */
export type CpaAccount = {
  id: string
  slug: string
  email: string
  planType: string
  disabled?: string
  models: string[]
  /** Discovered models permitted by provider settings; all models remain available to the editor. */
  providerModels?: string[]
  expiresAt?: number
}

export type QuotaWindow = { name: string; usedPercent?: number; resetsAt?: number }
export type QuotaSnapshot = { key: string; ts: number; planType?: string; windows: QuotaWindow[] }
export type UsageTotals = { requests?: number; totalTokens?: number; failed?: number }

/** Shared by the desktop views and the isolated preview's mock data source. */
export type CpaDataSource = {
  accounts(): Promise<CpaAccount[]>
  overview(range?: "today" | "7d" | "30d"): Promise<{ total?: UsageTotals }>
  quota(): Promise<QuotaSnapshot[]>
  refreshAccount(accountID: string): Promise<unknown>
  subscribe?(onChange: () => void): () => void
}
