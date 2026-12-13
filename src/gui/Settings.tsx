import type { PreferencesController } from "../preferences"
import { AccountsPage } from "./components/AccountsPage"
import { PreferencesPanel } from "./components/PreferencesPanel"
import { AccountPreferencesEditor } from "./components/AccountPreferencesEditor"
import type { CpaDataSource } from "../cpaData"

export function Settings(props: { loader: CpaDataSource; preferences: PreferencesController }) {
  return (
    <AccountsPage
      loader={props.loader}
      title="CPA accounts"
      description="Manage your connected ChatGPT and Codex accounts."
      preferences={props.preferences}
      manageAccounts
      controls={<PreferencesPanel preferences={props.preferences} />}
      accountControls={(account) => <AccountPreferencesEditor account={account} preferences={props.preferences} />}
    />
  )
}
