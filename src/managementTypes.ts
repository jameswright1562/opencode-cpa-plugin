import type { QuotaSnapshot } from "./store"

/** Safe client-facing metadata. Provider credentials are never part of this contract. */
export type ProviderSettings = { accountID: string; name: string; enabled: boolean; models: string[] }
export type ProviderUpdate = { accountID: string; name?: string; enabled?: boolean; models?: string[] }
export type AccountHealthCheck = {
  accountID: string
  checkedAt: number
  expiresAt: number
  credentials: "valid" | "error"
  quota: "updated" | "error" | "unavailable"
  snapshot?: QuotaSnapshot
  message?: string
}
