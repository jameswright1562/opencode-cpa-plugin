# CPA for OpenCode

**Your ChatGPT and Codex accounts, models, usage, and quotas. Inside OpenCode.**

[![npm version](https://img.shields.io/npm/v/opencode-cpa-plugin?color=32846e)](https://www.npmjs.com/package/opencode-cpa-plugin)
[![CI](https://github.com/jameswright1562/opencode-cpa-plugin/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jameswright1562/opencode-cpa-plugin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b)](./LICENSE)

CPA is an OpenCode V2 plugin for using multiple ChatGPT and Codex accounts
without running a separate CLIProxyAPI dashboard or usage tracker. Each account
gets its own model provider, with a desktop dashboard, terminal view, and shared
display preferences.

**Requests stay on the account you select.** The plugin does not silently switch
accounts when a request fails or a quota is exhausted.

[Install](#installation) · [Connect accounts](#connect-your-accounts) ·
[Settings](#shared-settings) · [Troubleshooting](#troubleshooting) ·
[Development](./docs/DEVELOPMENT.md) · [Releases](./docs/RELEASING.md)

## What you get

- **Per-account models.** Pick an account and model directly in OpenCode.
  Models are discovered from the Codex backend, with cached and fallback
  catalogs when discovery is unavailable. Limits, tool formats and inputs come
  from OpenCode's own OpenAI catalog.
- **Audio and video.** GPT-6.3 Astra takes audio attachments directly and
  watches videos through OpenAI's hosted Video Understanding tool.
- **A desktop dashboard.** See account status, requests, cached input, usage by
  model, quota windows, and reset times in a scrollable side panel.
- **A terminal dashboard.** Use `/cpa` for a summary and `/cpa-settings`
  to change preferences without leaving the terminal.
- **Shared settings.** Choose used or remaining quota, reporting periods,
  account aliases, privacy options, compact layouts, and warning thresholds.
- **Recorded usage.** Inspect requests, failures, token counts, latency,
  and estimated costs through agent tools and daily usage rollups.
- **Account management.** Sign in with ChatGPT in the browser, or import or remove accounts, name and enable providers,
  choose exposed models, and check credentials, quota, and reset times.
- **Agent account selection.** Compare live quota and recorded usage before
  choosing an explicit provider/model for a subagent.
- **A local proxy.** Forward Responses API requests through a loopback-only
  proxy, with account credential refresh handled by the plugin.

## A look inside

<img src="https://raw.githubusercontent.com/jameswright1562/opencode-cpa-plugin/main/docs/images/dashboard.png" width="420" alt="CPA desktop dashboard with demo accounts, usage totals, and quota bars" />

<details>
<summary>Account settings preview</summary>

<img src="https://raw.githubusercontent.com/jameswright1562/opencode-cpa-plugin/main/docs/images/settings.png" width="820" alt="CPA preferences for reporting, quota display, privacy, refresh, and warning thresholds" />

</details>

Screenshots use synthetic accounts. No real account information is shown.

## Installation

Requires **OpenCode 2.6 or newer** for the desktop UI, which runs on OpenCode’s
Psychoscript plugin runtime. The server and terminal entry points use the
OpenCode V2 plugin API.

```sh
opencode plugin add opencode-cpa-plugin
```

Restart OpenCode after installing. The command adds the plugin to your global
configuration, which is also where the desktop interface loads plugins from.

For explicit account paths, use a global `opencode.jsonc` entry like this:

```jsonc
{
  "plugins": [
    {
      "package": "opencode-cpa-plugin",
      "options": {
        "accountsDir": "C:/Users/you/.cli-proxy-api",
      },
    },
  ],
}
```

Replace `you` with your username. Use an **absolute path** for custom directories;
the plugin does not expand `~` in option values. Edit an existing plugin entry
rather than adding a second copy.

For a source checkout, see the [local development guide](./docs/DEVELOPMENT.md).

## Connect your accounts

Sign in from **Settings → CPA accounts → Continue with ChatGPT**, or from
`/cpa-settings` → **Providers, accounts, and live checks**. The browser opens on
the computer running OpenCode. After you approve ChatGPT plan usage, the plugin
saves that account and sends its requests to the Responses API.

Existing Codex account files still work. The loader supports CPA/CLIProxyAPI,
Codex CLI, and supported token-sharing formats.

1. Put account files in `.cli-proxy-api` in your home directory, or set
   `accountsDir` to the folder you already use. Skip this when you only sign in
   from the button.
2. Start or reload OpenCode. The plugin creates its own working copies and
   discovers each account's models.
3. Open `/models` and select a provider/model such as `cpa-personal/<model>`.
4. Open **CPA Usage** on desktop, or run `/cpa` in the terminal.

You can also open **Settings → CPA accounts → Connect an account**, enter the
absolute path to an existing sign-in JSON file, and select **Import account**.
The terminal offers the same action. This works even when the source account
folder does not exist.

New source files are picked up by the folder watcher or background scan.
Credential refresh updates only the plugin's working copies; source files are
left unchanged. Imports stay connected if their original file is moved.

### Server options

- **`accountsDir`**: source account folder. Defaults to `.cli-proxy-api` in
  your home directory.
- **`dataDir`**: parent folder for working copies. Defaults to
  `.local/share/opencode/cpa-plugin` in your home directory; copies are kept
  in its `accounts` subfolder.
- **`port`**: local proxy port. Defaults to `8318` on `127.0.0.1`.
- **`timeZone`**: IANA timezone for daily usage buckets, such as `Europe/London`.
  Defaults to the system timezone.
- **`contextLimit`**: input tokens a CPA model can hold before OpenCode treats
  its context as full. Defaults to `500000`.
- **`videoMaxBytes`**: largest video, in bytes, that `cpa_video_view` uploads.
  No limit unless you set one.

Usage records and display preferences live in OpenCode's plugin storage,
not in `dataDir`. Restart OpenCode after changing server options.

## Desktop and terminal

### Desktop

Open **CPA Usage** from the session panel menu, or use **Open CPA dashboard**
in the command palette. Scroll inside the panel to reach more accounts, or
focus it and use Page Down. Use **Settings → CPA accounts** to manage accounts
and preferences. **Open CPA logs** in the command palette or `/cpa-logs` in a
session opens recent CPA events. **Settings → CPA accounts → Restart CPA server**
restarts the CPA proxy, rescans accounts and models, and restarts its background
polling. Connected sessions reload CPA data when it finishes.

### Terminal

- **`/cpa`** opens the dashboard with the same display preferences as desktop.
- **`/cpa-settings`** opens native dialogs for display and account preferences.
- **`/cpa-report`** checks live quotas, adds a seven-day usage report to the
  session and asks the agent to summarise it. The agent answers in one reply
  without calling a tool.

### Agent tools

- **`cpa_usage_overview`**: recorded totals and breakdowns by model and day.
- **`cpa_usage_by_account`**: recorded totals grouped by account.
- **`cpa_quota_status`**: the latest stored quota windows and reset times.
- **`cpa_request_events`**: recent requests, with account, model, and failure filters.
- **`cpa_accounts_list`**: account metadata and models, without sign-in tokens.
- **`cpa_account_usage`**: compare every account's recorded token usage, available
  provider/model IDs, live quota, remaining percentages, and reset times. Fetches
  upstream quota by default; use `refresh: false` to inspect cached readings.
- **`cpa_account_refresh`**: refresh credentials and model discovery. Checked
  against the `cpa.account.refresh` permission action.
- **`cpa_video_view`**: watch a video with OpenAI's hosted Video Understanding
  tool. Only offered on CPA models that take video. See [Audio and video](#audio-and-video).

Tool output is compact JSON. Request events leave out emails and session IDs,
and `failed` only appears on failed requests.

For account-aware delegation, an agent can call `cpa_account_usage` with an exact
model ID, such as `{ "model": "gpt-example", "refresh": true }`, then use the
returned provider-qualified model with a delegation tool that supports model
selection. The report never recommends disabled, exhausted, unknown, stale,
reset-due, or refresh-failed accounts. Without a model filter, it recommends an
account and lists available models rather than choosing a model arbitrarily.
It does not spawn subagents, reserve quota, or switch accounts automatically.

### Audio and video

Attach an audio file to a GPT-6.3 Astra session and it is sent to the model as
audio.

OpenCode does not send video to models on the Responses API, and the ChatGPT
Codex endpoint rejects OpenAI's `video_read` tool. CPA uses the same route as
Codex CLI instead: when you attach an MP4 or WebM, or point at one, the model
calls `cpa_video_view` with its path. The first read uploads the file to the
session's ChatGPT account. Later reads of the same file reuse that upload and
return frames and audio for the time window the model asks for.

- The account needs OpenAI's Video Understanding app. Plus accounts have it;
  some workspace plans do not, and the tool then says so.
- Uploads are checked against the `cpa.video.upload` permission action. The
  default `build` agent allows every action, so add a rule to be asked first:

  ```jsonc
  { "permissions": [{ "action": "cpa.video.upload", "resource": "*", "effect": "ask" }] }
  ```

- Deleting the local file does not remove the upload from the account.

### OpenCode Quota

With [OpenCode Quota](https://github.com/slkiser/opencode-quota) installed, CPA
shares each enabled account's 5-hour and weekly quota with it. The rows appear
under **CPA** in its sidebar, status line and toasts, with no setup. Accounts are
named by the slug in their provider ID, and email addresses are not shared. Slugs
come from the account email, so they can still identify you in quota exports.

To hide them, turn the source off in OpenCode Quota's `settings.jsonc`:

```json
{ "providers": { "off": ["ext-cpa"] } }
```

## Shared settings

Desktop and terminal views connected to the **same OpenCode server** share one
saved preference store. Open views receive changes without restarting.

### Display

- **Usage period:** today, last 7 days, or last 30 days, including today in the
  configured reporting timezone.
- **Quota display:** percentage used or percentage remaining. Missing quota
  information stays unknown, not zero.
- **Model lists:** expanded, collapsed, or hidden. Collapsed lists show a count
  in the terminal.
- **Account order:** original, display name, or lowest quota usage. Quota sorting
  uses each account's most-used window.
- **Automatic refresh:** off, 30 seconds, 1 minute, or 5 minutes. Live server
  events still update views when polling is off.
- **Compact layout:** reduced spacing in cards and terminal output.
- **Warning thresholds:** choose warning and critical percentages, with
  `0 < warning < critical ≤ 100`. Colours reflect quota consumed, even when
  displaying remaining quota.

### Accounts and privacy

- **Hide email addresses:** keep account names visible without showing emails.
- **Show disabled accounts:** include or hide them on dashboards; Settings
  always lists every account.
- **Display names:** set an alias of up to 80 characters. Blank restores the
  original name.
- **Dashboard visibility:** hide individual accounts without disabling them
  for requests.

### Provider and account management

Expand **Provider and account management** on an account in Settings:

- **Provider name:** label shown in OpenCode's model picker. The provider ID
  stays stable, preserving saved model selections.
- **Enable provider:** allow or block new requests through this account. This
  differs from hiding a dashboard card.
- **Models exposed to OpenCode:** choose specific discovered models or all
  models, including models discovered later. An empty selection means all.
- **Check credentials and quota:** fetch a live quota reading, remaining
  percentages, and provider-reported reset times.
- **Refresh sign-in tokens:** force credential rotation and then check quota.
  This cannot reset subscription limits or restore consumed quota.
- **Remove account:** confirm disconnection and deletion of its plugin-owned
  credential copy. The original sign-in file and recorded usage are retained.
  Source-folder scans do not reconnect it; explicitly import it to restore it.

These operations are also available through `/cpa-settings` in the terminal.
Server options such as proxy port and account directories remain startup
configuration, not editable upstream URLs or API keys in the provider form.

Defaults are **7 days**, **percentage used**, **collapsed models**, **original
order**, a **1-minute refresh**, and **80% / 90% warning thresholds**. Compact mode
and email hiding are off; disabled accounts remain visible.

**Reset display settings** restores defaults while keeping aliases and visibility
choices. Usage totals always include all accounts, including hidden ones.

## Understanding the data

Usage totals cover requests sent through this plugin's proxy, not activity in
other ChatGPT or Codex clients. Cost figures are estimates based on configured
model prices, not subscription charges or an official billing statement.

Quota readings are stored snapshots, collected in the background and from
available response headers and `response.subscription_usage` stream events.
Check the snapshot timestamp to see their age.
Display refresh reloads stored data; it does not change upstream polling.

**Refresh account** checks credentials, fetches current quota and reset times,
refreshes available models, and reloads the display. **Reload data** only reloads
stored data. Expiry timestamps describe authentication credentials, not quota
reset times. Upstream quotas are usually percentages, not an exact remaining
token allowance.

## Troubleshooting

<details>
<summary>No accounts appear</summary>

Check that `accountsDir` points to a readable folder with supported account JSON
files. Unreadable or invalid files are skipped. Use an absolute path for custom
directories. Use **Continue with ChatGPT**, or point `accountsDir` at existing account files.

</details>

<details>
<summary>The desktop dashboard or settings page is missing</summary>

Use OpenCode Desktop 2.6 or later with the app’s local server selected. Install
CPA in global OpenCode config and enable it under **Settings → Extensions →
Plugins** when prompted. The desktop plugin needs the `server-write`
capability to call CPA’s account, usage, and preferences RPCs. For a source
checkout, run `bun run build:gui` before reloading the plugin.

</details>

<details>
<summary>Quotas are unknown, delayed, or different from another client</summary>

Check the snapshot timestamp and account status. Unknown means no usable reading
has been stored. Reloading reads local snapshots; upstream polling is separate.
Request totals only cover this plugin's proxy.

</details>

<details>
<summary>Settings differ between desktop and terminal</summary>

Check that both clients connect to the same OpenCode server. Separate servers
and the browser playground have separate preferences. Hidden accounts remain
accessible in Settings.

</details>

<details>
<summary>The local proxy cannot start</summary>

Check whether another service uses port `8318`. The plugin can reuse a recognised
CPA plugin proxy with matching local authentication; a different service or CPA
configuration on that port requires a different `port` option and a restart.

</details>

## Development and releases

- [Development guide](./docs/DEVELOPMENT.md): local installation, browser previews,
  verification commands, and code layout.
- [Release guide](./docs/RELEASING.md): CI, npm authentication, dry runs, version
  tags, automatic patch releases on main pushes, and prerelease publishing.
- [Report a bug](https://github.com/jameswright1562/opencode-cpa-plugin/issues)
  with your OpenCode version and affected view. Remove credentials from logs
  and screenshots before posting.

## Account storage

The proxy listens only on loopback and uses a locally generated bearer token.
Credentials are kept in plugin-owned copies and are not returned by account-list
or quota tools. The plugin requests restrictive file permissions where supported
by the operating system. Treat account files and backups as credentials, and
use accounts you are authorised to access.

## License

[MIT](./LICENSE)
