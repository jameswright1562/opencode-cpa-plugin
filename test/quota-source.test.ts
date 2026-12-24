import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { QuotaSnapshot } from "../src/cpaData"
import { buildQuotaSource, publishQuotaSource, quotaSourcesDir } from "../src/quotaSource"

const now = Date.parse("2026-01-10T12:00:00.000Z")
const hour = 3_600_000
const snapshot = (id: string, windows: QuotaSnapshot["windows"], model = ""): QuotaSnapshot => ({
  key: `quota/latest/${id}/${model}`,
  ts: now - 60_000,
  windows,
})

const originalState = process.env.XDG_STATE_HOME
let root = ""
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cpa-quota-source-"))
  process.env.XDG_STATE_HOME = root
})
afterEach(async () => {
  if (originalState === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = originalState
  await rm(root, { recursive: true, force: true })
})

test("publishes remaining quota per account under its provider ID", () => {
  const source = buildQuotaSource(
    [{ id: "one", slug: "personal" }],
    [
      snapshot("one", [{ name: "primary", usedPercent: 99 }], "gpt-small"),
      snapshot("one", [
        { name: "primary", usedPercent: 25, resetsAt: now + hour },
        { name: "secondary", usedPercent: 60 },
      ]),
    ],
    now,
  )
  expect(source).toEqual({
    version: 1,
    label: "CPA",
    updatedAt: "2026-01-10T12:00:00.000Z",
    accounts: [
      {
        id: "personal",
        label: "personal",
        opencodeProviderId: "cpa-personal",
        rows: [
          {
            id: "five_hour",
            label: "5-hour",
            window: "five_hour",
            percentRemaining: 75,
            observedAt: "2026-01-10T11:59:00.000Z",
            resetsAt: "2026-01-10T13:00:00.000Z",
          },
          {
            id: "weekly",
            label: "Weekly",
            window: "week",
            percentRemaining: 40,
            observedAt: "2026-01-10T11:59:00.000Z",
          },
        ],
      },
    ],
  })
})

test("leaves out disabled accounts, unread accounts and unknown percentages", () => {
  const source = buildQuotaSource(
    [
      { id: "off", slug: "off", disabled: "Provider disabled in CPA settings" },
      { id: "unread", slug: "unread" },
      { id: "unknown", slug: "unknown" },
    ],
    [
      snapshot("off", [{ name: "primary", usedPercent: 10 }]),
      snapshot("unknown", [{ name: "primary", resetsAt: now + hour }]),
    ],
    now,
  )
  expect(source.accounts).toEqual([])
})

test("writes nothing when OpenCode Quota is not installed", async () => {
  expect(await publishQuotaSource([], [])).toBe(false)
  expect(await readdir(root)).toEqual([])
})

test("replaces the previous file and leaves no temporary files", async () => {
  await mkdir(quotaSourcesDir(), { recursive: true })
  const accounts = [{ id: "one", slug: "personal" }]
  await publishQuotaSource(accounts, [snapshot("one", [{ name: "primary", usedPercent: 10 }])])
  await publishQuotaSource(accounts, [snapshot("one", [{ name: "primary", usedPercent: 30 }])])
  expect(await readdir(quotaSourcesDir())).toEqual(["cpa.json"])
  const saved = await Bun.file(join(quotaSourcesDir(), "cpa.json")).json()
  expect(saved.accounts[0].rows[0].percentRemaining).toBe(70)
})
