import { randomUUID } from "node:crypto"
import { rename, rm, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import type { CpaAccount, QuotaSnapshot } from "./cpaData"
import { quotasByAccount } from "./quota"

type SourceAccount = Pick<CpaAccount, "id" | "slug" | "disabled">

/** OpenCode Quota rejects a source file with more accounts than this. */
const MAX_ACCOUNTS = 32

const WINDOWS: Record<string, { id: string; label: string; window: string }> = {
  primary: { id: "five_hour", label: "5-hour", window: "five_hour" },
  secondary: { id: "weekly", label: "Weekly", window: "week" },
}

const iso = (ts: number) => new Date(ts).toISOString()

/** Where OpenCode Quota looks for quota published by other plugins. It creates this folder itself. */
export function quotaSourcesDir() {
  const state = process.env.XDG_STATE_HOME?.trim() || join(homedir(), ".local", "state")
  return join(state, "opencode", "opencode-quota", "sources")
}

/**
 * OpenCode Quota's external source format, version 1. Accounts are named by slug, never by email,
 * because these labels can reach quota exports.
 */
export function buildQuotaSource(accounts: SourceAccount[], snapshots: QuotaSnapshot[], now = Date.now()) {
  const latest = quotasByAccount(snapshots)
  const published = accounts
    .filter((account) => !account.disabled)
    .flatMap((account) => {
      const snapshot = latest[account.id]
      if (!snapshot) return []
      const rows = snapshot.windows.flatMap((item) => {
        const window = WINDOWS[item.name]
        if (!window || item.usedPercent === undefined) return []
        return [
          {
            ...window,
            percentRemaining: 100 - item.usedPercent,
            observedAt: iso(snapshot.ts),
            ...(item.resetsAt === undefined ? {} : { resetsAt: iso(item.resetsAt) }),
          },
        ]
      })
      if (!rows.length) return []
      return [{ id: account.slug, label: account.slug, opencodeProviderId: `cpa-${account.slug}`, rows }]
    })
    .slice(0, MAX_ACCOUNTS)
  return { version: 1, label: "CPA", updatedAt: iso(now), accounts: published }
}

/** Replaces cpa.json in one step so a reader never sees half a file. Does nothing without OpenCode Quota. */
export async function publishQuotaSource(accounts: SourceAccount[], snapshots: QuotaSnapshot[]) {
  const dir = quotaSourcesDir()
  const installed = await stat(dir).then(
    (info) => info.isDirectory(),
    () => false,
  )
  if (!installed) return false
  const temporary = join(dir, `.cpa-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, JSON.stringify(buildQuotaSource(accounts, snapshots), null, 2), { mode: 0o600 })
    await rename(temporary, join(dir, "cpa.json"))
  } finally {
    await rm(temporary, { force: true })
  }
  return true
}
