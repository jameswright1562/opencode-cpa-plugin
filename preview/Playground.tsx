import { createSignal, For, Show } from "solid-js"
import { Dashboard } from "../src/gui/Dashboard"
import { Settings } from "../src/gui/Settings"
import { createMockLoader, scenarios, type Scenario } from "./mockCpaData"
import { createPreviewPreferencesSource } from "./previewPreferences"
import { usePreferences } from "../src/usePreferences"
import { TuiPreview } from "./TuiPreview"
import { createPreviewManagement } from "./previewManagement"
import "./playground.css"

export function Playground() {
  const preferences = usePreferences(createPreviewPreferencesSource())
  const requestedComponent = new URLSearchParams(location.search).get("component")
  const initialComponent =
    requestedComponent === "settings" || requestedComponent === "tui" ? requestedComponent : "dashboard"
  const [component, setComponent] = createSignal(initialComponent)
  const [scenario, setScenario] = createSignal<Scenario>("healthy")
  const [dark, setDark] = createSignal(false)
  const [width, setWidth] = createSignal(initialComponent === "settings" ? 820 : 420)
  const changeComponent = (selected: string) => {
    setComponent(selected)
    setWidth(selected === "settings" ? 820 : 420)
    const url = new URL(location.href)
    url.searchParams.set("component", selected)
    history.replaceState(null, "", url)
  }

  return (
    <main class="playground">
      <header class="intro">
        <h1>CPA component playground</h1>
        <p>Preview the desktop dashboard, account settings, and terminal summary using demo accounts.</p>
      </header>

      <section class="controls" aria-label="Preview controls">
        <label>
          Component
          <select value={component()} onChange={(event) => changeComponent(event.currentTarget.value)}>
            <option value="dashboard">CPA dashboard</option>
            <option value="settings">CPA Settings</option>
            <option value="tui">TUI summary</option>
          </select>
        </label>
        <label>
          Scenario
          <select value={scenario()} onChange={(event) => setScenario(event.currentTarget.value as Scenario)}>
            <For each={Object.entries(scenarios)}>{([value, label]) => <option value={value}>{label}</option>}</For>
          </select>
        </label>
        <label class="width-control">
          Panel width: {width()} px
          <input
            type="range"
            min="320"
            max="1100"
            step="10"
            value={width()}
            onInput={(event) => setWidth(event.currentTarget.valueAsNumber)}
          />
        </label>
        <label class="theme-control">
          <input type="checkbox" checked={dark()} onChange={(event) => setDark(event.currentTarget.checked)} />
          Dark background
        </label>
      </section>

      <section
        class="stage"
        aria-label={
          component() === "settings"
            ? "CPA Settings preview"
            : component() === "tui"
              ? "TUI summary preview"
              : "Dashboard preview"
        }
      >
        <div
          class="component-frame"
          classList={{ dark: dark(), "is-dashboard": component() === "dashboard" }}
          style={{ width: `${width()}px` }}
        >
          <Show when={scenario()} keyed>
            {(selected) => {
              const { loader, management } = createPreviewManagement(createMockLoader(selected))
              return (
                <Show
                  when={component() === "tui"}
                  fallback={
                    <Show
                      when={component() === "settings"}
                      fallback={
                        <Dashboard
                          loader={loader}
                          preferences={preferences}
                          onOpenSettings={() => changeComponent("settings")}
                        />
                      }
                    >
                      <Settings loader={loader} preferences={preferences} management={management} />
                    </Show>
                  }
                >
                  <TuiPreview loader={loader} preferences={preferences} />
                </Show>
              )
            }}
          </Show>
        </div>
      </section>

      <footer>
        <p>Preferences apply to every preview view and are saved in this browser, separately from OpenCode.</p>
        <p>Edit the component source to see live updates. Dashboard starts at 420 px; Settings starts at 820 px.</p>
        <p>
          The desktop views use the real account components. The terminal preview uses the shared text formatter.
          Account data and refresh actions are simulated; no sign-in credentials are required.
        </p>
      </footer>
    </main>
  )
}
