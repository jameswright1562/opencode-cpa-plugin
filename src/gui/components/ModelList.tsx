import { For, Show } from "solid-js"
import type { CpaPreferences } from "../../preferences"

export function ModelList(props: { models: string[]; accountName: string; mode: CpaPreferences["modelList"] }) {
  const list = () => (
    <ul aria-label={`${props.accountName} models`}>
      <For each={props.models}>{(model) => <li>{model}</li>}</For>
    </ul>
  )
  return (
    <Show when={props.mode !== "hidden"}>
      <div class="cpa-models">
        <Show
          when={props.models.length}
          fallback={<p class="cpa-muted">No models discovered. Try refreshing this account.</p>}
        >
          <Show
            when={props.mode === "collapsed"}
            fallback={
              <>
                <span class="cpa-muted">Available models ({props.models.length})</span>
                {list()}
              </>
            }
          >
            <details>
              <summary>Available models ({props.models.length})</summary>
              {list()}
            </details>
          </Show>
        </Show>
      </div>
    </Show>
  )
}
