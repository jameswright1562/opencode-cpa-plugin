import type { Plugin } from "@opencode/plugin/tui"
import type { CpaAccount } from "./cpaData"
import { healthCheckMessage, type ManagementSource } from "./managementData"

export async function openTuiManagement(
  context: Pick<Plugin.Context, "ui">,
  source: ManagementSource,
  loadAccounts: () => Promise<CpaAccount[]>,
) {
  const { ui } = context
  try {
    const action = await ui.dialog.select({
      title: "CPA account management",
      options: [
        { value: "signin", title: "Continue with ChatGPT", description: "Open the browser and sign in" },
        { value: "import", title: "Import an account", description: "Use an existing sign-in JSON file" },
        { value: "provider", title: "Edit a provider", description: "Name, enablement, and models" },
        { value: "check", title: "Check credentials, quota, and reset times" },
        { value: "tokens", title: "Refresh sign-in tokens", description: "Does not reset usage limits" },
        { value: "remove", title: "Remove an account", description: "Keeps original files and recorded usage" },
      ],
    })
    if (!action) return
    if (action === "signin") {
      try {
        await source.signInChatGpt()
      } catch (err) {
        const message = err instanceof Error ? err.message : ""
        ui.toast.show({
          message:
            message.startsWith("ChatGPT") || message.startsWith("Sign-in") || message.startsWith("A ChatGPT")
              ? message
              : "Could not complete ChatGPT sign-in. Try again.",
        })
        return
      }
      ui.toast.show({ message: "Codex account connected. 5-hour and weekly limits update from requests." })
      return
    }
    if (action === "import") {
      const filePath = await ui.dialog.prompt({
        title: "Account file path",
        description: "Absolute path on this computer to a CPA, Codex CLI, or token-sharing sign-in JSON file.",
      })
      if (!filePath?.trim()) return
      await source.importAccount({ filePath: filePath.trim() })
      ui.toast.show({ message: "Account imported. Its provider is ready to use." })
      return
    }
    const accounts = await loadAccounts()
    if (!accounts.length) {
      ui.toast.show({ message: "No accounts connected. Import an account first." })
      return
    }
    const accountID = await ui.dialog.select({
      title: "Choose account",
      options: accounts.map((account) => ({ value: account.id, title: account.slug, description: account.planType })),
    })
    if (!accountID) return
    if (action === "remove") {
      if (
        !(await ui.dialog.confirm({
          title: "Remove account?",
          message: "This disconnects its CPA provider. The original sign-in file and recorded usage stay unchanged.",
          label: { confirm: "Remove account" },
        }))
      )
        return
      await source.removeAccount({ accountID })
      ui.toast.show({ message: "Account removed." })
    }
    if (action === "check" || action === "tokens") {
      const result = await source.checkAccount({ accountID, forceRefresh: action === "tokens" })
      const windows = result.snapshot?.windows
        .map(
          (window) =>
            `${window.name}: ${window.usedPercent === undefined ? "usage unknown" : `${window.usedPercent}% used`}; ${window.resetsAt === undefined ? "reset unknown" : `resets ${new Date(window.resetsAt).toLocaleString()}`}`,
        )
        .join("\n")
      await ui.dialog.alert({
        title: "Account check",
        message: [healthCheckMessage(result), windows].filter(Boolean).join("\n\n"),
      })
    }
    if (action === "provider") {
      const provider = (await source.getManagement()).providers.find((row) => row.accountID === accountID)
      if (!provider) throw new Error("Provider unavailable")
      const field = await ui.dialog.select({
        title: "Provider settings",
        options: [
          { value: "name", title: "Change provider name", description: provider.name || "Default account name" },
          { value: "enabled", title: provider.enabled ? "Disable provider" : "Enable provider" },
          {
            value: "models",
            title: "Choose exposed models",
            description: provider.models.length ? provider.models.join(", ") : "All discovered models",
          },
        ],
      })
      if (!field) return
      if (field === "enabled") await source.updateProvider({ accountID, enabled: !provider.enabled })
      if (field === "name") {
        const name = await ui.dialog.prompt({
          title: "Provider name",
          description: "Leave blank for the default. The provider ID stays unchanged.",
          value: provider.name,
        })
        if (name === undefined) return
        if (name.trim().length > 80) {
          ui.toast.show({ message: "Provider names must be at most 80 characters." })
          return
        }
        await source.updateProvider({ accountID, name: name.trim() })
      }
      if (field === "models") {
        const value = await ui.dialog.prompt({
          title: "Exposed models",
          description: "Comma-separated model IDs. Blank exposes all discovered models, including new ones.",
          value: provider.models.join(", "),
        })
        if (value === undefined) return
        const models = [
          ...new Set(
            value
              .split(",")
              .map((model) => model.trim())
              .filter(Boolean),
          ),
        ]
        const available = accounts.find((account) => account.id === accountID)!.models
        if (models.some((model) => !available.includes(model) && !provider.models.includes(model))) {
          ui.toast.show({ message: `Choose discovered model IDs: ${available.join(", ")}` })
          return
        }
        await source.updateProvider({ accountID, models })
      }
      ui.toast.show({ message: "Provider updated. Model selections have been reloaded." })
    }
  } catch {
    ui.toast.show({
      title: "CPA account management",
      message: "Could not complete the action. Check the account file or connection and try again.",
    })
  }
}
