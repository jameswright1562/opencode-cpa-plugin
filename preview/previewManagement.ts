import type { CpaAccount, CpaDataSource, QuotaSnapshot } from "../src/cpaData"
import type { ManagementSource } from "../src/managementData"
import type { ProviderSettings } from "../src/managementTypes"

/** In-memory demo operations. Never opens a real path or handles credentials. */
export function createPreviewManagement(base: CpaDataSource) {
  const removed = new Set<string>()
  const imported: CpaAccount[] = []
  const providers = new Map<string, ProviderSettings>()
  const snapshots = new Map<string, QuotaSnapshot>()
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((listener) => listener())
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  async function accounts() {
    return [...(await base.accounts()), ...imported].filter((account) => !removed.has(account.id))
  }
  async function provider(accountID: string) {
    if (!(await accounts()).some((account) => account.id === accountID)) throw new Error("Demo account not found")
    return providers.get(accountID) ?? { accountID, name: "", enabled: true, models: [] }
  }
  const management: ManagementSource = {
    getManagement: async () => ({
      providers: await Promise.all((await accounts()).map((account) => provider(account.id))),
    }),
    updateProvider: async (input) => {
      providers.set(input.accountID, { ...(await provider(input.accountID)), ...input })
      emit()
    },
    importAccount: async ({ filePath }) => {
      if (!filePath.trim()) throw new Error("Enter a demo path")
      const count = imported.length + 1
      imported.push({
        id: `demo-import-${count}`,
        slug: `imported-${count}`,
        email: `imported-${count}@example.com`,
        planType: "plus",
        models: ["gpt-6", "gpt-6-mini"],
      })
      emit()
    },
    signInChatGpt: async () => {
      const count = imported.length + 1
      imported.push({
        id: `demo-chatgpt-${count}`,
        slug: `chatgpt-${count}`,
        email: `chatgpt-${count}@example.com`,
        planType: "plus",
        models: ["gpt-6.1-sol"],
      })
      emit()
    },
    removeAccount: async ({ accountID }) => {
      await provider(accountID)
      removed.add(accountID)
      emit()
    },
    checkAccount: async ({ accountID }) => {
      await provider(accountID)
      await base.refreshAccount(accountID)
      const snapshot = {
        key: `quota/latest/${accountID}/`,
        ts: Date.now(),
        windows: [
          { name: "primary", usedPercent: 25, resetsAt: Date.now() + 3_600_000 },
          { name: "secondary", usedPercent: 40, resetsAt: Date.now() + 86_400_000 },
        ],
      }
      snapshots.set(accountID, snapshot)
      emit()
      return {
        accountID,
        checkedAt: Date.now(),
        expiresAt: Date.now() + 3_600_000,
        credentials: "valid",
        quota: "updated",
        snapshot,
      }
    },
    subscribe,
  }
  const loader: CpaDataSource = {
    ...base,
    accounts: async () =>
      Promise.all(
        (await accounts()).map(async (account) =>
          Object.assign({}, account, {
            disabled:
              account.disabled ||
              (!(await provider(account.id)).enabled ? "Provider disabled in CPA settings" : undefined),
            providerModels: account.models.filter(
              (model) => !providers.get(account.id)?.models.length || providers.get(account.id)!.models.includes(model),
            ),
          }),
        ),
      ),
    quota: async () =>
      [
        ...(await base.quota()).filter(
          (row) => !snapshots.has(row.key.split("/")[2] ?? "") && !removed.has(row.key.split("/")[2] ?? ""),
        ),
        ...snapshots.values(),
      ].filter((row) => !removed.has(row.key.split("/")[2] ?? "")),
    subscribe,
  }
  return { loader, management }
}
