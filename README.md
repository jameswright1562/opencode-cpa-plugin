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
- TUI: `/cpa` for the dashboard, `/cpa-settings` for preferences.

### Shared display settings

Desktop **Settings → CPA accounts** and the terminal **`/cpa-settings`** menu
edit the same server-backed preferences. Open views subscribe to preference
changes, so they update without restarting the plugin when connected to that
same OpenCode server.

| Setting                          | Choices / behaviour                                                                                       |
| :------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| Usage period                     | Today, last 7 days, last 30 days; calendar days in the configured reporting timezone, including today     |
| Quota display                    | Percentage used or remaining; unknown values stay unknown                                                 |
| Model lists                      | Collapsed counts, expanded names, or hidden                                                               |
| Account order                    | Original, display name, or lowest quota usage (the most-used window determines the order)                 |
| Automatic refresh                | Off, 30 seconds, 1 minute, or 5 minutes; server events remain enabled when polling is off                 |
| Compact layout                   | Less spacing in GUI cards and terminal output                                                             |
| Hide email addresses             | Omit email addresses while retaining account names                                                        |
| Show disabled accounts           | Include or hide disabled accounts on dashboards; Settings always keeps every account accessible           |
| Warning / critical thresholds    | Configurable consumed percentages, with `0 < warning < critical ≤ 100`; independent of quota display mode |
| Per-account display name         | An optional alias, up to 80 characters; blank restores the original name                                  |
| Per-account dashboard visibility | Hide an account from GUI and terminal dashboards without disabling it for requests                        |

Defaults are 7 days, percentage used, collapsed models, original order, refresh
every minute, normal spacing, visible emails and disabled accounts, and 80% / 90%
warning thresholds. **Reset display settings** preserves account names and
visibility choices. Invalid updates are rejected before storage is written;
failed saves retain the last good preferences and offer a retry.

These are presentation preferences, not provider configuration. They do not
change account credentials, proxy ports, model routing or upstream refresh
cadence. Usage totals always cover all accounts, including hidden ones.

## Development

```sh
bun install
bun run check   # prettier + oxlint + tsgo typecheck (both configs) + GUI bundle build
bun test
bun run dev:gui # rebuild dist/gui-experimental.cjs on change
```

### Browser component preview

Run `bun run dev:preview` and open the local URL printed in the terminal
(normally `http://127.0.0.1:5173`). You can open that URL in VS Code's integrated
browser to keep the preview beside your code.

The [playground](./preview/Playground.tsx) renders the actual
[dashboard](./src/gui/Dashboard.tsx) and [CPA Settings](./src/gui/Settings.tsx)
with [synthetic data](./preview/mockCpaData.ts). Use the Component selector to switch,
or open `http://127.0.0.1:5173/?component=settings` directly. The **TUI summary**
view (`?component=tui`) exercises the exact shared terminal text formatter;
it is not an emulation of the native OpenCode terminal renderer.
Choose healthy accounts, no accounts, exhausted quotas, an unreachable server,
slow loading, a failed refresh, unavailable quotas, or unknown quota values.
The many-models scenario covers three accounts, long model lists and large totals.
Adjust the panel width or background. Source edits update live.
The dashboard preview has a fixed-height panel, matching the desktop host:
scroll inside it with the mouse wheel or focus the panel and use Page Down.
Settings keeps normal page scrolling.
No account credentials, network API calls, or running OpenCode instance are
needed. A scenario change remounts the view so its initial loading runs
again with the selected data.

The actual Settings controls use the shared preference controller with
[browser-local preview storage](./preview/previewPreferences.ts). Changes apply
to the dashboard and terminal summary, persist across reloads, and synchronise
between playground tabs. Preview preferences are separate from real server
settings. Account scenarios do not reset them.

Both views render the same [account components](./src/gui/components/) and
[scoped styles](./src/gui/accounts.css) in preview and in OpenCode; no SDK
context or host-control mocks are required. The styles inherit the host font
and foreground colour. Refresh simulates a short request, updates the mock
quota, and exercises the real loading and error handling. Check the full desktop
integration in OpenCode, including the native terminal settings dialogs.

### GUI structure

- [Dashboard](./src/gui/Dashboard.tsx) adds the selected-period usage summary.
- [Settings](./src/gui/Settings.tsx) uses the same account management layout.
- [AccountsPage](./src/gui/components/AccountsPage.tsx) composes the shared page;
  [AccountCard](./src/gui/components/AccountCard.tsx),
  [QuotaBar](./src/gui/components/QuotaBar.tsx), and
  [UsageSummary](./src/gui/components/UsageSummary.tsx) render reusable UI pieces.
- [PreferencesPanel](./src/gui/components/PreferencesPanel.tsx) composes reusable
  settings controls; [AccountPreferencesEditor](./src/gui/components/AccountPreferencesEditor.tsx)
  edits aliases and dashboard visibility.
- [useCpaData](./src/useCpaData.ts) manages polling, host-event subscriptions,
  refresh actions, partial failures, and stale-request protection.
- [quota](./src/quota.ts) selects account-wide snapshots and formats quota data;
  [quotaDisplay](./src/quotaDisplay.ts) converts used / remaining values.
- [preferences](./src/preferences.ts) defines defaults and validates updates;
  [preferenceStore](./src/preferenceStore.ts) serializes persisted server writes,
  and [usePreferences](./src/usePreferences.ts) handles reactive client state.
- [tuiSettings](./src/tuiSettings.ts) provides native settings dialogs;
  [tuiSummary](./src/tuiSummary.ts) applies the same display preferences in text.
- [registerGui](./src/gui/registerGui.tsx) connects the desktop views to CPA RPC,
  commands, settings navigation, and the composer pill.

Data reloads at the configured interval and on account/usage events. Polling
reads stored data, not the upstream quota API. Account refresh uses
the existing RPC to refresh credentials and discover models, then reloads the
accounts and latest stored quotas. It does not claim that stored quota snapshots
are live upstream readings; each account shows its quota snapshot time.

[The preview Vite configuration](./vite.preview.config.ts) is independent of the
desktop plugin bundler. `bun run dev:gui` still watches the desktop bundle;
`bun run dev:preview` starts the browser server. To verify the playground build,
run `bun run build:preview`; its output goes to `dist/preview`.

The package is self-contained and npm-publishable (`@opencode/plugin` is a
normal dependency; no local-path links):

```sh
bun run check
npm publish
```

### GitHub Actions and npm releases

[CI](./.github/workflows/ci.yml) runs on pull requests, pushes to `main`, and
manual runs. It uses the pinned Bun version from the package manifest, installs
the frozen lockfile, runs formatting/lint/typechecks/tests, builds the plugin
and preview, and checks the npm package contents.

[Release to npm](./.github/workflows/release.yml) runs when a GitHub release is
published. The tag must exactly match the package version, prefixed with `v`
(for example `v0.1.0`). Stable versions publish to npm `latest`; versions such as
`0.2.0-beta.1` publish to `next` and must be marked as a prerelease on GitHub.
Draft releases do not publish. Every release runs the checks again, builds the
GUI, verifies all public entry points in the packed archive, then publishes
that exact archive with provenance. The preview build, tests, workflow files,
and local configuration are not shipped to npm.

#### One-time npm authentication setup

Prefer [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).
In the npm package settings, add a GitHub Actions trusted publisher:

- Organization or user: `jameswright1562`
- Repository: `opencode-cpa-plugin`
- Workflow filename: `release.yml` (filename only)
- Environment: leave blank; this workflow does not declare an environment
- Allowed actions: enable direct `npm publish`

The workflow grants the publish job `id-token: write` and uses Node 24. npm
automatically uses the configured OIDC identity; no npm token is needed for
normal trusted releases. Provenance requires the source repository to be public.

For a first publication before a package/trusted publisher has been configured,
or when trusted publishing is unavailable, add an npm publishing token as the
GitHub repository secret **`NPM_TOKEN`**. Give it permission to publish this
package and the appropriate noninteractive publishing/2FA bypass capability.
The workflow passes it only to the publish step as a fallback. After configuring
and successfully testing trusted publishing, remove the bootstrap secret.
Never put a token in the repository or workflow source.

#### Release procedure

1. Commit and push these workflow, source and lockfile changes first.
2. Set a new version in the package manifest and run `bun install --lockfile-only`
   so the lockfile records the version too. Keep both in the release commit.
3. Commit and push the version change, create the matching tag such as
   `v0.1.0`, and push the tag. A tag push alone does not publish.
4. Optional: in GitHub Actions, run **Release to npm** manually with that existing
   tag and **dry_run** checked. This validates everything without npm credentials
   and without publishing. The workflow must be on the default branch to appear
   in the manual Actions menu.
5. Publish a GitHub release for that tag to publish to npm. Alternatively, a manual
   workflow run with **dry_run** unchecked publishes the selected tag.

Already-published npm versions cannot be replaced. For a retry after a successful
publish, choose a new version rather than reusing the old one. The workflow does
not automatically commit, bump versions, create tags, or create GitHub releases.

For a local package-content check after building, run `bun run package:check`.
Manual `npm pack` and `npm publish` also build the GUI through the `prepack`
script, so Bun and development dependencies must be installed before using them.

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
