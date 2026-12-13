import { AccountsPage } from "./components/AccountsPage"
import type { CpaDataSource } from "./types"

export function Settings(props: { loader: CpaDataSource }) {
  return (
    <AccountsPage
      loader={props.loader}
      title="CPA accounts"
      description="Manage your connected ChatGPT and Codex accounts."
    />
  )
}
