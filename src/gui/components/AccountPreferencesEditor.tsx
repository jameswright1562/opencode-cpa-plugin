import { createEffect, createSignal, createUniqueId } from "solid-js"
import type { CpaAccount } from "../../cpaData"
import type { PreferencesController } from "../../preferences"
import { PreferenceToggle } from "./PreferenceControls"

export function AccountPreferencesEditor(props: { account: CpaAccount; preferences: PreferencesController }) {
  const profile = () => props.preferences.value().accounts[props.account.id]
  const [name, setName] = createSignal(profile()?.displayName ?? "")
  const [dirty, setDirty] = createSignal(false)
  const id = createUniqueId()
  const busy = () => props.preferences.loading() || props.preferences.saving()
  createEffect(() => {
    if (!dirty()) setName(profile()?.displayName ?? "")
  })
  return (
    <div class="cpa-account-preferences">
      <form
        class="cpa-name-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (await props.preferences.update({ accounts: { [props.account.id]: { displayName: name().trim() } } }))
            setDirty(false)
        }}
      >
        <label for={id}>
          Display name
          <input
            id={id}
            aria-label={`Display name for ${props.account.slug}`}
            value={name()}
            placeholder={props.account.slug}
            maxLength={80}
            disabled={busy()}
            onInput={(event) => {
              setDirty(true)
              setName(event.currentTarget.value)
            }}
          />
        </label>
        <button
          class="cpa-button"
          type="submit"
          disabled={busy() || !dirty()}
          aria-label={`Save name for ${props.account.slug}`}
        >
          Save name
        </button>
      </form>
      <PreferenceToggle
        label={`Show ${props.account.slug} on dashboards`}
        description="Hiding an account does not disable it for requests."
        checked={!profile()?.hiddenFromDashboard}
        disabled={busy()}
        onChange={(visible) =>
          props.preferences.update({ accounts: { [props.account.id]: { hiddenFromDashboard: !visible } } })
        }
      />
    </div>
  )
}
