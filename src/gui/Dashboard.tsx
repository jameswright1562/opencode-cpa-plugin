import { AccountsPage } from "./components/AccountsPage"
import type { CpaDataSource } from "./types"

export function Dashboard(props: { loader: CpaDataSource }) {
  return (
    <AccountsPage
      loader={props.loader}
      title="CPA Usage"
      description="Your accounts, usage, and available quota."
      showUsage
    />
  )
}
