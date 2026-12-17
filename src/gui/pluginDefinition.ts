import { Plugin } from "@opencode/plugin/gui"

const logo =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z" fill="currentColor"/></svg>'

export const definition = Plugin.define({
  icons: { logo },
  i18n: {
    en: {
      title: "CPA Usage",
      "command.open": "Open CPA dashboard",
      "command.refresh": "Reload CPA data",
      "command.group": "CPA",
      "panel.title": "CPA Usage",
      "logs.title": "CPA Logs",
      "logs.command": "Open CPA logs",
      "settings.title": "CPA accounts",
      "settings.description":
        "Manage ChatGPT and Codex accounts, quota display, and shared desktop and terminal preferences.",
      "settings.accounts": "Accounts",
      "settings.refresh": "Refresh",
      "titlebar.status": "CPA accounts",
    },
  },
})
