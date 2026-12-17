import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { PluginLogLine } from "../../pluginLog"
import styles from "../accounts.css?inline"

export function LogsPanel(props: {
  load: () => Promise<PluginLogLine[]>
  subscribe: (onLine: (line: PluginLogLine) => void) => () => void
}) {
  const [lines, setLines] = createSignal<PluginLogLine[]>([])
  const [error, setError] = createSignal<string>()
  let list: HTMLDivElement | undefined
  let follow = true

  const pin = () => {
    if (!follow || !list) return
    list.scrollTop = list.scrollHeight
  }

  const push = (line: PluginLogLine) => {
    setLines((current) => {
      const next = [...current, line]
      return next.length > 200 ? next.slice(next.length - 200) : next
    })
    queueMicrotask(pin)
  }

  onMount(() => {
    let live = false
    const queued: PluginLogLine[] = []
    const stop = props.subscribe((line) => {
      if (!live) queued.push(line)
      else push(line)
    })
    onCleanup(stop)
    void props
      .load()
      .then((initial) => {
        const merged = initial.slice(-200)
        for (const line of queued) merged.push(line)
        setLines(merged.slice(-200))
        live = true
        queueMicrotask(pin)
      })
      .catch(() => setError("Could not load logs."))
  })

  return (
    <section class="cpa-view is-panel cpa-logs" aria-label="CPA logs" tabIndex={0}>
      <style>{styles}</style>
      <header class="cpa-page-header">
        <div>
          <h2>CPA Logs</h2>
          <p class="cpa-muted">Recent sign-in, quota, and proxy events. Tokens are not recorded.</p>
        </div>
      </header>
      <Show when={error()}>
        <p class="cpa-feedback is-error" role="alert">
          {error()}
        </p>
      </Show>
      <div
        class="cpa-log-list"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        ref={(element) => {
          list = element
          pin()
        }}
        onScroll={(event) => {
          const el = event.currentTarget
          follow = el.scrollHeight - el.scrollTop - el.clientHeight < 32
        }}
      >
        <Show when={lines().length > 0} fallback={<p class="cpa-muted">No log lines yet.</p>}>
          <For each={lines()}>
            {(line) => (
              <p class="cpa-log-line" classList={{ "is-error": line.level === "error" }}>
                <time datetime={new Date(line.timestamp).toISOString()}>
                  {new Date(line.timestamp).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </time>
                <span class="cpa-log-level">{line.level}</span>
                <span class="cpa-log-message">{line.message}</span>
              </p>
            )}
          </For>
        </Show>
      </div>
    </section>
  )
}
