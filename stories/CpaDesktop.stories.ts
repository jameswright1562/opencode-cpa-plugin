import type { Meta, StoryObj } from "@storybook/html-vite"
import { expect, fn } from "storybook/test"
import { DEFAULT_PREFERENCES } from "../src/defaultPreferences"
import { createDesktopViews, type DesktopData, type DesktopActions } from "../src/desktop/views"
import type { PluginLogLine } from "../src/pluginLog"
import { editor, runePreview, storySurface, view } from "./rune-preview"

const views = createDesktopViews(runePreview)
const now = Date.UTC(2026, 11, 18, 11, 0)
const account = {
  id: "demo-account",
  slug: "demo-account",
  email: "demo@example.com",
  planType: "Plus",
  models: ["gpt-6.1-sol", "gpt-6.1-terra"],
}
const data: DesktopData = {
  preferences: DEFAULT_PREFERENCES,
  preferencesReady: true,
  accounts: [account],
  quotas: {
    "demo-account": {
      key: "quota/latest/demo-account",
      ts: now,
      windows: [
        { name: "primary", usedPercent: 84, resetsAt: now + 45 * 60_000 },
        { name: "secondary", usedPercent: 26, resetsAt: now + 3 * 86_400_000 },
      ],
    },
  },
  total: { requests: 23, totalTokens: 12800, failed: 1 },
  providers: [{ accountID: account.id, name: "Demo account", enabled: true, models: [] }],
  errors: [],
  loading: false,
  busy: false,
  expandedModels: new Map(),
  now,
}
const doNothing = () => {}
const actions: DesktopActions = {
  restartServer: fn(),
  reload: fn(),
  openSettings: fn(),
  refreshAccount: fn(),
  toggleModels: fn(),
  updatePreferences: fn(),
  resetPreferences: doNothing,
  saveThresholds: doNothing,
  signIn: fn(),
  importAccount: fn(),
  selectAccount: doNothing,
  saveDisplayName: doNothing,
  enableProvider: doNothing,
  selectModels: doNothing,
  saveProvider: doNothing,
  checkAccount: doNothing,
  removeAccount: fn(),
}
type Args = {
  page: "dashboard" | "settings" | "logs"
  data: DesktopData
  actions: DesktopActions
  lines?: PluginLogLine[]
  logError?: string
}
const meta = {
  args: { page: "dashboard", data, actions },
  parameters: { layout: "fullscreen" },
  render: (args) => {
    if (args.page === "logs")
      return storySurface(views.logs(view, args.lines, args.logError ?? "", args.actions.reload))
    if (args.page === "settings")
      return storySurface(
        views.settings(
          view,
          args.data,
          args.actions,
          {
            path: editor(),
            displayName: editor(),
            providerName: editor("Demo account"),
            warning: editor("80"),
            critical: editor("90"),
          },
          account.id,
          [],
        ),
      )
    return storySurface(views.dashboard(view, args.data, args.actions))
  },
} satisfies Meta<Args>
export default meta
type Story = StoryObj<Args>

export const Dashboard: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByText("84% used")).toBeVisible()
    await expect(canvas.getByText("12,800 tokens")).toBeVisible()
    await userEvent.click(canvas.getByRole("button", { name: "Show models (2)" }))
    await expect(args.actions.toggleModels).toHaveBeenCalledWith(account.id, true)
    await userEvent.click(canvas.getByRole("button", { name: "Refresh account" }))
    await expect(args.actions.refreshAccount).toHaveBeenCalledWith(account.id)
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }))
    await expect(args.actions.openSettings).toHaveBeenCalled()
  },
}
export const RemainingQuota: Story = {
  args: {
    data: {
      ...data,
      preferences: { ...data.preferences, hideEmails: true, quotaDisplay: "remaining", modelList: "expanded" },
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("16% remaining")).toBeVisible()
    await expect(canvas.getByText("gpt-6.1-sol, gpt-6.1-terra")).toBeVisible()
    await expect(canvas.queryByText(account.email, { exact: false })).not.toBeInTheDocument()
  },
}
export const EmptyDashboard: Story = {
  args: { data: { ...data, accounts: [], quotas: {}, total: undefined } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/no accounts connected/i)).toBeVisible()
  },
}
export const LoadingDashboard: Story = {
  args: { data: { ...data, accounts: undefined, quotas: {}, total: undefined, loading: true } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Loading CPA data…")).toBeVisible()
    await expect(canvas.getByRole("button", { name: "Reload" })).toBeDisabled()
  },
}
export const UnavailableDashboard: Story = {
  args: { data: { ...data, accounts: undefined, quotas: {}, total: undefined, errors: ["Could not load accounts."] } },
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Could not load accounts.")
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }))
    await expect(args.actions.reload).toHaveBeenCalled()
  },
}
export const Settings: Story = {
  args: { page: "settings" },
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("button", { name: "Import account" })).toBeDisabled()
    await userEvent.click(canvas.getByRole("button", { name: "Restart CPA server" }))
    await expect(args.actions.restartServer).toHaveBeenCalled()
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Quota display" }), "remaining")
    await expect(args.actions.updatePreferences).toHaveBeenCalledWith({ quotaDisplay: "remaining" })
    await userEvent.click(canvas.getByRole("switch", { name: "Hide email addresses" }))
    await expect(args.actions.updatePreferences).toHaveBeenCalledWith({ hideEmails: true })
    await userEvent.click(canvas.getByRole("button", { name: "Continue with ChatGPT" }))
    await expect(args.actions.signIn).toHaveBeenCalled()
    await userEvent.click(canvas.getByRole("button", { name: "Remove account" }))
    await expect(args.actions.removeAccount).toHaveBeenCalledWith(account)
  },
}
export const BusySettings: Story = {
  args: { page: "settings", data: { ...data, busy: true } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Continue with ChatGPT" })).toBeDisabled()
    await expect(canvas.getByRole("button", { name: "Restart CPA server" })).toBeDisabled()
    await expect(canvas.getByRole("combobox", { name: "Quota display" })).toBeDisabled()
  },
}
export const Logs: Story = {
  args: { page: "logs", lines: [{ level: "info", timestamp: now, message: "Quota checked for demo account." }] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/quota checked for demo account/i)).toBeVisible()
  },
}
export const EmptyLogs: Story = { args: { page: "logs", lines: [] } }
export const LoadingLogs: Story = { args: { page: "logs" } }
export const UnavailableLogs: Story = {
  args: { page: "logs", logError: "Could not load CPA logs." },
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Could not load CPA logs.")
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }))
    await expect(args.actions.reload).toHaveBeenCalled()
  },
}
