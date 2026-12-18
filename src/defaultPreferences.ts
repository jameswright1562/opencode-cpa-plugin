import type { CpaPreferences } from "./preferences"

export const DEFAULT_PREFERENCES: CpaPreferences = {
  range: "7d",
  quotaDisplay: "used",
  compact: false,
  hideEmails: false,
  showDisabledAccounts: true,
  accountSort: "original",
  modelList: "collapsed",
  refreshIntervalSeconds: 60,
  warningPercent: 80,
  criticalPercent: 90,
  accounts: {},
}
