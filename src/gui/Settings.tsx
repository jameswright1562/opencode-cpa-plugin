import type { PreferencesController } from "../preferences"
import { AccountsPage } from "./components/AccountsPage"
import { PreferencesPanel } from "./components/PreferencesPanel"
import { AccountPreferencesEditor } from "./components/AccountPreferencesEditor"
import type { CpaDataSource } from "../cpaData"
import type { ManagementSource } from "../managementData"
import { AccountImportPanel, ProviderEditor, useAccountManagement } from "./components/AccountManagement"

export function Settings(props: {
  loader: CpaDataSource
  preferences: PreferencesController
  management?: ManagementSource
}) {
  const management = props.management ? useAccountManagement(props.management) : undefined
  return (
    <AccountsPage
      loader={props.loader}
      title="CPA accounts"
      description="Manage your accounts and personalise the desktop and terminal dashboards."
      preferences={props.preferences}
      manageAccounts
      controls={
        <>
          {management && <AccountImportPanel management={management} />}
          <PreferencesPanel preferences={props.preferences} />
        </>
      }
      accountControls={(account) => (
        <>
          <AccountPreferencesEditor account={account} preferences={props.preferences} />
          {management && <ProviderEditor account={account} management={management} />}
        </>
      )}
    />
  )
}
