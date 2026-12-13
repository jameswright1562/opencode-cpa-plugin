import type { PreferencesController } from "../preferences"
import { AccountsPage } from "./components/AccountsPage"
import type { CpaDataSource } from "../cpaData"

export function Dashboard(props: {
  loader: CpaDataSource
  preferences: PreferencesController
  onOpenSettings?: () => void
}) {
  return (
    <AccountsPage
      loader={props.loader}
      title="CPA Usage"
      description="Track account usage, quota limits, and reset times."
      showUsage
      scrollable
      preferences={props.preferences}
      onOpenSettings={props.onOpenSettings}
    />
  )
}
