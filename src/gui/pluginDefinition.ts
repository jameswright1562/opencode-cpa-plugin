import { Plugin, Store } from "@opencode/plugin/gui"
import { Schema } from "effect"

const logo =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z" fill="currentColor"/></svg>'

export const definition = Plugin.define({
  stores: {
    prefs: Store.global(
      Schema.Struct({
        range: Schema.Union([Schema.Literal("today"), Schema.Literal("7d"), Schema.Literal("30d")]),
      }),
      { range: "7d" },
    ),
  },
  icons: { logo },
  i18n: {
    en: {
      title: "CPA Usage",
      "command.open": "Open CPA dashboard",
      "command.refresh": "Refresh CPA quotas",
      "command.group": "CPA",
      "panel.title": "CPA Usage",
      "settings.title": "CPA accounts",
      "settings.description": "ChatGPT/Codex accounts pooled by the CPA plugin, with usage tracking.",
      "settings.accounts": "Accounts",
      "settings.refresh": "Refresh",
      "titlebar.status": "CPA accounts",
    },
  },
})
