import type { Types } from "effect"
import type { CpaRpcOutput } from "./rpc"

/** Credential-free RPC data shared by desktop, terminal, and browser previews. */
export type CpaAccount = Types.DeepMutable<CpaRpcOutput<"accounts">["accounts"][number]>
export type QuotaSnapshot = Types.DeepMutable<CpaRpcOutput<"quota">["snapshots"][number]>
export type QuotaWindow = QuotaSnapshot["windows"][number]
export type UsageTotals = Partial<Pick<CpaRpcOutput<"overview">["total"], "requests" | "totalTokens" | "failed">>

/** Shared by the desktop views and the isolated preview's mock data source. */
export type CpaDataSource = {
  accounts(): Promise<CpaAccount[]>
  overview(range?: "today" | "7d" | "30d"): Promise<{ total?: UsageTotals }>
  quota(): Promise<QuotaSnapshot[]>
  refreshAccount(accountID: string): Promise<unknown>
  subscribe?(onChange: () => void): () => void
}
