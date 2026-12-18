import type { Types } from "effect"
import type { CpaRpcInput, CpaRpcOutput } from "./rpc"

/** Provider credentials are excluded from the RPC contract. */
export type ProviderSettings = CpaRpcOutput<"getManagement">["providers"][number]
export type ProviderUpdate = CpaRpcInput<"updateProvider">
export type AccountHealthCheck = Types.Mutable<CpaRpcOutput<"checkAccount">>
