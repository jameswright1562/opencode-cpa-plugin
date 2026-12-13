import { Show } from "solid-js"
import type { CpaDataSource } from "../src/cpaData"
import type { PreferencesController } from "../src/preferences"
import { useCpaData } from "../src/useCpaData"
import { formatTuiSummary } from "../src/tuiSummary"

/** Exercises the exact terminal formatter and data hook without a native terminal renderer. */
export function TuiPreview(props: { loader: CpaDataSource; preferences: PreferencesController }) {
  const data = useCpaData(props.loader, { includeUsage: true, preferences: props.preferences.value })
  const summary = () =>
    formatTuiSummary({
      accounts: data.accounts(),
      quotas: data.quotas(),
      total: data.total(),
      loading: data.loading(),
      errors: data.errors(),
      preferences: props.preferences.value(),
      now: Date.now(),
    })
  return (
    <div class="tui-preview">
      <h2>CPA terminal summary</h2>
      <p>The same account summary used by the terminal, with your preview preferences applied.</p>
      <pre class="tui-summary" aria-label="CPA terminal output">
        {summary()}
      </pre>
      <Show when={props.preferences.error()}>
        <p role="alert">{props.preferences.error()}</p>
      </Show>
    </div>
  )
}
