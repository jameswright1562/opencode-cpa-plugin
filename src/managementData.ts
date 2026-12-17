import type { ProviderSettings, AccountHealthCheck } from "./managementTypes"

/** Credential-free operations shared by desktop, terminal, and demo adapters. */
export type ManagementSource = {
  getManagement(): Promise<{ providers: ProviderSettings[] }>
  updateProvider(input: { accountID: string; name?: string; enabled?: boolean; models?: string[] }): Promise<unknown>
  importAccount(input: { filePath: string }): Promise<unknown>
  signInChatGpt(): Promise<unknown>
  removeAccount(input: { accountID: string }): Promise<unknown>
  checkAccount(input: { accountID: string; forceRefresh?: boolean }): Promise<AccountHealthCheck>
  subscribe?(onChange: () => void): () => void
}

export function healthCheckMessage(result: AccountHealthCheck): string {
  if (result.credentials === "error")
    return result.message ?? "Credential check failed. Sign in again and import the updated file."
  if (result.quota === "unavailable")
    return (
      result.message ??
      "Credentials checked. Recorded token totals still update from requests. ChatGPT plan windows are not on this sign-in."
    )
  if (result.quota === "error")
    return result.message ?? "Credentials checked, but quota could not be fetched. Try again."
  return "Credentials checked. Quota and reset times updated."
}
