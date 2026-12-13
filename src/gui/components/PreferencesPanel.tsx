import { createEffect, createSignal, createUniqueId, Show } from "solid-js"
import { DEFAULT_PREFERENCES, type CpaPreferences, type PreferencesController } from "../../preferences"
import { PreferenceSelect, PreferenceToggle } from "./PreferenceControls"

export function PreferencesPanel(props: { preferences: PreferencesController }) {
  const prefs = () => props.preferences.value()
  const busy = () => props.preferences.loading() || props.preferences.saving()
  const [warning, setWarning] = createSignal(String(prefs().warningPercent))
  const [critical, setCritical] = createSignal(String(prefs().criticalPercent))
  const [dirty, setDirty] = createSignal(false)
  const id = createUniqueId()
  createEffect(() => {
    if (!dirty()) {
      setWarning(String(prefs().warningPercent))
      setCritical(String(prefs().criticalPercent))
    }
  })
  const valid = () =>
    Number.isFinite(Number(warning())) &&
    Number.isFinite(Number(critical())) &&
    Number(warning()) > 0 &&
    Number(warning()) < Number(critical()) &&
    Number(critical()) <= 100
  return (
    <section class="cpa-preferences" aria-label="CPA preferences">
      <div class="cpa-section-heading">
        <h3>Preferences</h3>
        <span class="cpa-muted" role="status">
          {props.preferences.saving()
            ? "Saving…"
            : props.preferences.loading()
              ? "Loading preferences…"
              : props.preferences.error()
                ? "Preferences need attention"
                : "Saved across GUI and TUI"}
        </span>
      </div>
      <PreferenceSelect
        label="Usage period"
        description="Choose how many calendar days to include in desktop and terminal usage totals."
        value={prefs().range}
        disabled={busy()}
        options={[
          ["today", "Today"],
          ["7d", "Last 7 days"],
          ["30d", "Last 30 days"],
        ]}
        onChange={(range) => props.preferences.update({ range: range as CpaPreferences["range"] })}
      />
      <PreferenceSelect
        label="Quota display"
        description="Show the percentage used or the percentage remaining."
        value={prefs().quotaDisplay}
        disabled={busy()}
        options={[
          ["used", "Percentage used"],
          ["remaining", "Percentage remaining"],
        ]}
        onChange={(value) => props.preferences.update({ quotaDisplay: value as CpaPreferences["quotaDisplay"] })}
      />
      <PreferenceSelect
        label="Model lists"
        description="Show model names, keep a collapsible list, or hide the list from account cards."
        value={prefs().modelList}
        disabled={busy()}
        options={[
          ["collapsed", "Collapsed"],
          ["expanded", "Expanded"],
          ["hidden", "Hidden"],
        ]}
        onChange={(value) => props.preferences.update({ modelList: value as CpaPreferences["modelList"] })}
      />
      <PreferenceSelect
        label="Account order"
        description="Sort by display name or quota usage, or keep the original account order."
        value={prefs().accountSort}
        disabled={busy()}
        options={[
          ["original", "Original order"],
          ["name", "Display name"],
          ["quota", "Lowest quota usage"],
        ]}
        onChange={(value) => props.preferences.update({ accountSort: value as CpaPreferences["accountSort"] })}
      />
      <PreferenceSelect
        label="Automatic refresh"
        description="Choose how often to reload stored usage and quotas. Live updates continue when polling is off."
        value={String(prefs().refreshIntervalSeconds)}
        disabled={busy()}
        options={[
          ["0", "Off"],
          ["30", "Every 30 seconds"],
          ["60", "Every minute"],
          ["300", "Every 5 minutes"],
        ]}
        onChange={(value) =>
          props.preferences.update({
            refreshIntervalSeconds: Number(value) as CpaPreferences["refreshIntervalSeconds"],
          })
        }
      />
      <PreferenceToggle
        label="Compact layout"
        description="Reduce spacing in account cards and terminal output."
        checked={prefs().compact}
        disabled={busy()}
        onChange={(compact) => props.preferences.update({ compact })}
      />
      <PreferenceToggle
        label="Hide email addresses"
        description="Hide emails on the desktop and in the terminal while keeping account names visible."
        checked={prefs().hideEmails}
        disabled={busy()}
        onChange={(hideEmails) => props.preferences.update({ hideEmails })}
      />
      <PreferenceToggle
        label="Show disabled accounts"
        description="Include disabled accounts on dashboards. They always remain available here in Settings."
        checked={prefs().showDisabledAccounts}
        disabled={busy()}
        onChange={(showDisabledAccounts) => props.preferences.update({ showDisabledAccounts })}
      />
      <form
        class="cpa-threshold-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (!valid()) return
          if (
            await props.preferences.update({ warningPercent: Number(warning()), criticalPercent: Number(critical()) })
          )
            setDirty(false)
        }}
      >
        <div>
          <h4>Quota warning thresholds</h4>
          <p class="cpa-muted">Colours use the percentage consumed, even when displaying remaining quota.</p>
        </div>
        <div class="cpa-threshold-inputs">
          <label for={`${id}-warning`}>
            Warning (%)
            <input
              id={`${id}-warning`}
              type="number"
              min="1"
              max="99"
              step="1"
              value={warning()}
              disabled={busy()}
              aria-invalid={!valid()}
              onInput={(event) => {
                setDirty(true)
                setWarning(event.currentTarget.value)
              }}
            />
          </label>
          <label for={`${id}-critical`}>
            Critical (%)
            <input
              id={`${id}-critical`}
              type="number"
              min="2"
              max="100"
              step="1"
              value={critical()}
              disabled={busy()}
              aria-invalid={!valid()}
              onInput={(event) => {
                setDirty(true)
                setCritical(event.currentTarget.value)
              }}
            />
          </label>
          <button class="cpa-button" type="submit" disabled={busy() || !valid() || !dirty()}>
            Save thresholds
          </button>
        </div>
        <Show when={!valid()}>
          <p class="cpa-feedback is-error" role="alert">
            Enter thresholds with 0 &lt; warning &lt; critical ≤ 100.
          </p>
        </Show>
      </form>
      <button
        class="cpa-button cpa-reset-preferences"
        type="button"
        disabled={busy()}
        onClick={async () => {
          if (await props.preferences.update({ ...structuredClone(DEFAULT_PREFERENCES), accounts: prefs().accounts }))
            setDirty(false)
        }}
      >
        Reset display settings
      </button>
      <p class="cpa-muted cpa-setting-help">
        Resetting display settings preserves your account names and visibility choices.
      </p>
    </section>
  )
}
