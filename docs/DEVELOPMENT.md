# Development

[Back to the README](../README.md)

## Local setup

Use Bun **1.3.14**, matching [package.json](../package.json).
Node/npm are also used for package verification.

```sh
git clone https://github.com/jameswright1562/opencode-cpa-plugin.git
cd opencode-cpa-plugin
bun install
bun run build:gui
```

Point your global OpenCode plugin entry at the absolute checkout path:

```jsonc
{
  "plugins": [
    {
      "package": "C:/code/opencode-cpa-plugin",
      "options": {
        "accountsDir": "C:/Users/you/.cli-proxy-api",
      },
    },
  ],
}
```

Replace both paths. Do not keep the checkout and npm package installed as two
entries for the same plugin. Restart OpenCode when switching sources or loading
an updated server and GUI bundle.

## Browser preview

```sh
bun run dev:preview
```

Open the URL printed by Vite, normally `http://127.0.0.1:5173`. No running
OpenCode server or account credentials are needed.

- **Dashboard:** `?component=dashboard` renders the real dashboard in a
  fixed-height panel. Scroll inside it, or focus it and use Page Down.
- **Settings:** `?component=settings` renders the actual settings controls.
- **Terminal summary:** `?component=tui` renders the shared text formatter,
  not an emulation of the native terminal renderer.

Scenarios cover healthy accounts, long model lists, empty accounts, exhausted
or unknown quotas, slow loading, connection failures, and refresh errors.
Adjust the width and background to check responsive layouts.

Preview preferences use browser-local storage. They persist across reloads and
sync between playground tabs, but never change real plugin preferences.
Changing scenarios does not reset them. Source edits update through hot reload.

Provider edits, account imports/removals, and health checks are in-memory demo
operations. Importing a path creates a synthetic account and never reads a real
file. Changing scenarios or reloading resets those demo management operations.

## Verification and builds

```sh
bun run check
bun test
bun run dev:gui
bun run build:preview
bun run package:check
```

- **`check`** runs formatting, lint, both TypeScript configurations, and the GUI build.
- **`test`** covers proxy behaviour, usage storage, data loading, preferences,
  native terminal settings/rendering, and release guards.
- **`dev:gui`** watches the desktop GUI bundle. Reload the host to load changes
  when needed.
- **`build:preview`** builds the playground into `dist/preview`.
- **`package:check`** checks the npm file list after the GUI is built. Public
  entry points must exist; preview and test files must not be shipped.

The [preview Vite configuration](../vite.preview.config.ts) is independent of
the [desktop bundler](../vite.config.ts). Check the actual OpenCode integration
as well as the browser preview.

## Code layout

- [src/index.ts](../src/index.ts): server setup, providers, tools, RPC, watchers,
  and background discovery/quota polling.
- [src/accounts.ts](../src/accounts.ts): file normalisation, working copies,
  and credential refresh.
- [src/accountManagement.ts](../src/accountManagement.ts): import/removal,
  persisted provider settings, stable IDs, and live health checks.
- [src/accountUsage.ts](../src/accountUsage.ts): credential-free account
  comparisons and conservative subagent account recommendations.
- [src/managementTypes.ts](../src/managementTypes.ts) and
  [src/managementData.ts](../src/managementData.ts): browser-safe management
  contracts shared with desktop and terminal adapters.
- [src/proxy.ts](../src/proxy.ts): account-pinned forwarding and usage capture.
- [src/store.ts](../src/store.ts): request events, snapshots, and daily rollups.
- [src/preferences.ts](../src/preferences.ts) and
  [src/preferenceStore.ts](../src/preferenceStore.ts): defaults, validation,
  and serialized writes.
- [src/usePreferences.ts](../src/usePreferences.ts) and
  [src/useCpaData.ts](../src/useCpaData.ts): shared reactive client state.
- [src/gui/](../src/gui/): desktop registration, pages, controls, and scoped styles.
- [src/tui.tsx](../src/tui.tsx), [src/tuiSettings.ts](../src/tuiSettings.ts), and
  [src/tuiSummary.ts](../src/tuiSummary.ts): native terminal integration and text output.
- [preview/](../preview/): mock data, browser-only persistence, and playground.
- [scripts/](../scripts/): release version and archive checks.

GUI styles are included in the published bundle. Keep preference rules in shared
modules rather than duplicating them across desktop and terminal views.

## Documentation screenshots

The README images use synthetic accounts from the many-models preview scenario,
a light background, and default preferences. Capture the dashboard panel and
preferences section directly, without surrounding playground controls. Never
include real account details or credentials.

## Publishing

See the [release guide](./RELEASING.md). The npm package includes source entry
points and the compiled GUI, not the playground or development tools.
