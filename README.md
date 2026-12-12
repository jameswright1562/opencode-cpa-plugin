# opencode-cpa-plugin

OpenCode **V2** plugin that replaces a standalone CPA (CLIProxyAPI) + CPA Usage
Keeper deployment with one integrated package:

- **Per-account providers** — one OpenCode provider per ChatGPT/Codex account
  (`cpa-<account>/<model>`), each listing only that account's models, discovered
  live from the Codex backend. Requests are pinned to the selected account; no
  silent cross-account substitution.
- **Local proxy** — the server part runs an OpenAI-compatible Responses proxy on
  `127.0.0.1:8318` (first plugin instance owns it, others adopt), forwarding to
  `chatgpt.com/backend-api/codex` with pooled OAuth credentials (single-flight
  refresh, atomic write-back to plugin-owned account copies).
- **Usage tracking** — every proxied request is recorded (tokens incl.
  cached/reasoning, latency, TTFT, status, cost estimate) into OpenCode's
  plugin storage with daily rollups by account/model.
- **Quota visibility** — 5h/weekly windows and per-model limits from
  `/wham/usage` and response headers, refreshed in the background.
- **Surfaces** — Desktop GUI (side panel dashboard, Settings → CPA accounts with
  quota/reset countdowns, composer pill), TUI (`/cpa`), agent tools (`cpa.*`),
  and a `/cpa-report` command.

## Install

Requires OpenCode V2. Add to your **global** `opencode.jsonc` (Desktop GUI parts
only load from global config):

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/opencode-cpa-plugin",
      "options": {
        "port": 8318,
        "accountsDir": "~/.cli-proxy-api",
        "dataDir": "~/.local/share/opencode/cpa-plugin",
      },
    },
  ],
}
```

For a published install: `opencode plugin add opencode-cpa-plugin`.

Or drop this directory under `~/.config/opencode/plugins/` for auto-discovery.

## Accounts

Point `accountsDir` at a directory of CPA-format Codex auth files
(`codex-*.json` with `access_token`/`refresh_token`/`id_token`/`account_id` —
the format CLIProxyAPI writes to its `auth-dir`, default `~/.cli-proxy-api`).
The plugin copies them on first load into `<dataDir>/accounts/` and only ever
refreshes its copies — existing CPA installations sharing the source directory
are never modified. Adding a new auth file to `accountsDir` is picked up by
the directory watcher.

Options:

| Option        | Default                              | Meaning                               |
| ------------- | ------------------------------------ | ------------------------------------- |
| `port`        | `8318`                               | Local proxy port (avoid CPA's 8317)   |
| `accountsDir` | `~/.cli-proxy-api`                   | Source CPA auth files                 |
| `dataDir`     | `~/.local/share/opencode/cpa-plugin` | Plugin-owned account copies live here |
| `timeZone`    | system zone                          | Day bucketing for usage rollups       |

## Usage

- Pick `cpa-<account>/<model>` in `/models`.
- Agent tools: `cpa_usage_overview`, `cpa_usage_by_account`,
  `cpa_quota_status`, `cpa_request_events`, `cpa_accounts_list`,
  `cpa_account_refresh` (permission-gated).
- Desktop: side-panel **CPA Usage**, Settings → **CPA accounts**.
- TUI: `/cpa`.

## Development

```sh
bun install
bun run check   # prettier + oxlint + tsgo typecheck (both configs) + GUI bundle build
bun test
bun run dev:gui # rebuild dist/gui-experimental.cjs on change
```

The package is self-contained and npm-publishable (`@opencode/plugin` is a
normal dependency; no local-path links):

```sh
bun run check
npm publish
```

## Notes

- Model limits for the gpt-6 family use catalog values (1,050,000 context /
  922,000 input / 128,000 output) rather than the Codex backend's
  CLI-effective 272k window.
- Use only accounts you own. Account files are bearer credentials — the plugin
  stores its copies with `0600` permissions and never exposes tokens via tools,
  RPC, or the UI.
- The GUI part (`gui-experimental`) requires the server part to load; Desktop
  only loads GUI parts from the global config.

## License

MIT
