import { createEffect, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js"
import type { CpaAccount } from "../../cpaData"
import type { ProviderSettings } from "../../managementTypes"
import { healthCheckMessage, type ManagementSource } from "../../managementData"
import { PreferenceToggle } from "./PreferenceControls"

export function useAccountManagement(source: ManagementSource) {
  const [providers, setProviders] = createSignal<ProviderSettings[]>([])
  const [busy, setBusy] = createSignal(false)
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal("")
  const [status, setStatus] = createSignal("")
  let version = 0
  let disposed = false
  async function reload() {
    const request = ++version
    try {
      const result = await source.getManagement()
      if (!disposed && request === version) {
        setProviders(result.providers)
        setError("")
      }
    } catch {
      if (!disposed && request === version)
        setError("Provider settings could not be loaded. Retry before making changes.")
    } finally {
      if (!disposed && request === version) setLoading(false)
    }
  }
  onMount(() => {
    void reload()
    const stop = source.subscribe?.(() => void reload())
    onCleanup(() => stop?.())
  })
  onCleanup(() => {
    disposed = true
    version++
  })
  async function run(action: () => Promise<unknown>, successMessage: string): Promise<boolean> {
    if (busy()) return false
    setBusy(true)
    setError("")
    setStatus("")
    try {
      await action()
      if (!disposed) {
        await reload()
        setStatus(successMessage)
      }
      return true
    } catch (err) {
      if (!disposed) {
        const message = err instanceof Error ? err.message : ""
        setError(
          message.startsWith("ChatGPT") || message.startsWith("Sign-in") || message.startsWith("A ChatGPT")
            ? message
            : "The action could not be completed. Check the account file or connection and try again.",
        )
      }
      return false
    } finally {
      if (!disposed) setBusy(false)
    }
  }
  return { source, providers, busy, loading, error, status, reload, run }
}

export type AccountManagementController = ReturnType<typeof useAccountManagement>

export function AccountImportPanel(props: { management: AccountManagementController }) {
  const [path, setPath] = createSignal("")
  const id = createUniqueId()
  return (
    <section class="cpa-preferences" aria-label="Connect an account">
      <h3>Connect an account</h3>
      <p class="cpa-setting-help cpa-muted">
        Continue with ChatGPT opens the Codex browser sign-in on this computer. You can also import a CPA, Codex CLI, or
        token-sharing sign-in JSON file. The original file stays untouched.
      </p>
      <button
        class="cpa-button"
        type="button"
        disabled={props.management.busy()}
        onClick={() =>
          void props.management.run(
            () => props.management.source.signInChatGpt(),
            "Codex account connected. 5-hour and weekly limits update from requests.",
          )
        }
      >
        Continue with ChatGPT
      </button>
      <form
        class="cpa-name-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (
            await props.management.run(
              () => props.management.source.importAccount({ filePath: path().trim() }),
              "Account imported. Its provider is ready to use.",
            )
          )
            setPath("")
        }}
      >
        <label for={id}>
          Account file path
          <input
            id={id}
            required
            value={path()}
            placeholder="C:/Users/you/.codex/auth.json"
            disabled={props.management.busy()}
            onInput={(event) => setPath(event.currentTarget.value)}
          />
        </label>
        <button class="cpa-button" disabled={props.management.busy() || !path().trim()} type="submit">
          Import account
        </button>
      </form>
      <p class="cpa-setting-help cpa-muted">Use an absolute path on the computer running OpenCode.</p>
      <Show when={props.management.loading()}>
        <p role="status" class="cpa-setting-help">
          Loading provider settings…
        </p>
      </Show>
      <Show when={props.management.error()}>
        <p role="alert" class="cpa-feedback is-error">
          {props.management.error()}
        </p>
        <button class="cpa-button" type="button" onClick={() => void props.management.reload()}>
          Retry provider settings
        </button>
      </Show>
      <Show when={props.management.status()}>
        <p role="status" class="cpa-feedback">
          {props.management.status()}
        </p>
      </Show>
    </section>
  )
}

export function ProviderEditor(props: { account: CpaAccount; management: AccountManagementController }) {
  const current = () => props.management.providers().find((provider) => provider.accountID === props.account.id)
  const [name, setName] = createSignal("")
  const [models, setModels] = createSignal<string[]>([])
  const [dirty, setDirty] = createSignal(false)
  const [confirming, setConfirming] = createSignal(false)
  const [checkStatus, setCheckStatus] = createSignal("")
  const [checkError, setCheckError] = createSignal(false)
  const [checkedExpiry, setCheckedExpiry] = createSignal<number>()
  const id = createUniqueId()
  const disabled = () => props.management.busy() || props.management.loading() || !current()
  const choices = () => [...new Set([...props.account.models, ...models()])]
  createEffect(() => {
    const provider = current()
    if (provider && !dirty()) {
      setName(provider.name)
      setModels([...provider.models])
    }
  })
  async function check(forceRefresh = false) {
    setCheckStatus("")
    await props.management.run(async () => {
      const result = await props.management.source.checkAccount({ accountID: props.account.id, forceRefresh })
      setCheckedExpiry(result.expiresAt)
      setCheckError(result.credentials === "error" || result.quota === "error")
      setCheckStatus(healthCheckMessage(result))
    }, "Account check completed.")
  }
  return (
    <details class="cpa-provider-editor">
      <summary>Provider and account management</summary>
      <p class="cpa-setting-help cpa-muted">
        Provider ID: <code>cpa-{props.account.slug}</code>. Renaming keeps saved model selections working.
      </p>
      <PreferenceToggle
        label={`Enable provider for ${props.account.slug}`}
        description="Disabling stops new requests through this account. It stays connected."
        checked={current()?.enabled ?? true}
        disabled={disabled()}
        onChange={(enabled) =>
          props.management.run(
            () => props.management.source.updateProvider({ accountID: props.account.id, enabled }),
            "Provider updated.",
          )
        }
      />
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (
            await props.management.run(
              () =>
                props.management.source.updateProvider({
                  accountID: props.account.id,
                  name: name().trim(),
                  models: models(),
                }),
              "Provider saved. Model selections have been reloaded.",
            )
          )
            setDirty(false)
        }}
      >
        <label class="cpa-provider-name" for={id}>
          Provider name
          <input
            id={id}
            value={name()}
            maxLength={80}
            placeholder={`CPA · ${props.account.slug}`}
            disabled={disabled()}
            onInput={(event) => {
              setDirty(true)
              setName(event.currentTarget.value)
            }}
          />
        </label>
        <fieldset class="cpa-model-choices" disabled={disabled()}>
          <legend>Models exposed to OpenCode</legend>
          <label>
            <input
              type="checkbox"
              checked={!models().length}
              onChange={() => {
                setDirty(true)
                setModels([])
              }}
            />{" "}
            All discovered models, including new ones
          </label>
          <For each={choices()}>
            {(model) => (
              <label>
                <input
                  type="checkbox"
                  checked={models().includes(model)}
                  onChange={(event) => {
                    setDirty(true)
                    setModels(
                      event.currentTarget.checked ? [...models(), model] : models().filter((value) => value !== model),
                    )
                  }}
                />{" "}
                {model}
              </label>
            )}
          </For>
        </fieldset>
        <button class="cpa-button" type="submit" disabled={disabled() || !dirty()}>
          Save provider
        </button>
      </form>
      <div class="cpa-management-actions">
        <button class="cpa-button" type="button" disabled={disabled()} onClick={() => void check()}>
          Check credentials and quota
        </button>
        <button class="cpa-button" type="button" disabled={disabled()} onClick={() => void check(true)}>
          Refresh sign-in tokens
        </button>
        <button class="cpa-button is-danger" type="button" disabled={disabled()} onClick={() => setConfirming(true)}>
          Remove account
        </button>
      </div>
      <p class="cpa-setting-help cpa-muted">
        Sign-in credential expiry:{" "}
        {(() => {
          const expiry = checkedExpiry() ?? props.account.expiresAt
          return expiry && Number.isFinite(expiry) ? new Date(expiry).toLocaleString() : "Not available"
        })()}
        .
      </p>
      <p class="cpa-setting-help cpa-muted">
        Checks fetch current quota and reset times. Refreshing sign-in tokens does not reset usage limits.
      </p>
      <Show when={checkStatus()}>
        <p class="cpa-feedback" classList={{ "is-error": checkError() }} role={checkError() ? "alert" : "status"}>
          {checkStatus()}
        </p>
      </Show>
      <Show when={confirming()}>
        <div class="cpa-removal-confirm" role="group" aria-label={`Confirm removal of ${props.account.slug}`}>
          <p>
            Remove this account from CPA? Its provider will be disconnected. The original sign-in file and recorded
            usage will be kept.
          </p>
          <div class="cpa-management-actions">
            <button
              class="cpa-button is-danger"
              type="button"
              disabled={disabled()}
              onClick={() =>
                void props.management.run(
                  () => props.management.source.removeAccount({ accountID: props.account.id }),
                  "Account removed. The source sign-in file was not changed.",
                )
              }
            >
              Confirm removal
            </button>
            <button
              class="cpa-button"
              type="button"
              disabled={props.management.busy()}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      </Show>
    </details>
  )
}
