import { createSignal, For, Show } from "solid-js"
import { Dashboard } from "../src/gui/Dashboard"
import { Settings } from "../src/gui/Settings"
import { createMockLoader, scenarios, type Scenario } from "./mockCpaData"
import "./playground.css"

export function Playground() {
  const initialComponent =
    new URLSearchParams(location.search).get("component") === "settings" ? "settings" : "dashboard"
  const [component, setComponent] = createSignal(initialComponent)
  const [scenario, setScenario] = createSignal<Scenario>("healthy")
  const [dark, setDark] = createSignal(false)
  const [width, setWidth] = createSignal(initialComponent === "settings" ? 820 : 420)

  return (
    <main class="playground">
      <header class="intro">
        <h1>CPA component playground</h1>
        <p>Real CPA components with synthetic data. No OpenCode server or account credentials needed.</p>
      </header>

      <section class="controls" aria-label="Preview controls">
        <label>
          Component
          <select
            value={component()}
            onChange={(event) => {
              const selected = event.currentTarget.value
              setComponent(selected)
              setWidth(selected === "settings" ? 820 : 420)
              const url = new URL(location.href)
              url.searchParams.set("component", selected)
              history.replaceState(null, "", url)
            }}
          >
            <option value="dashboard">CPA dashboard</option>
            <option value="settings">CPA Settings</option>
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

      <section class="stage" aria-label={component() === "settings" ? "CPA Settings preview" : "Dashboard preview"}>
        <div class="component-frame" classList={{ dark: dark() }} style={{ width: `${width()}px` }}>
          <Show when={scenario()} keyed>
            {(selected) => {
              const loader = createMockLoader(selected)
              return (
                <Show when={component() === "settings"} fallback={<Dashboard loader={loader} />}>
                  <Settings loader={loader} />
                </Show>
              )
            }}
          </Show>
        </div>
      </section>

      <footer>
        <p>Edit the component source to see live updates. Dashboard starts at 420 px; Settings starts at 820 px.</p>
        <p>
          Both views use the same real account components and styles. All accounts and refresh actions here are
          simulated.
        </p>
      </footer>
    </main>
  )
}
