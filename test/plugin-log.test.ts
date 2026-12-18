import { afterEach, expect, test } from "bun:test"
import { checkAccountHealth } from "../src/accountManagement"
import { parseAccountFile } from "../src/accounts"
import { createPluginLog, logQuotaCheck, LOG_CAP } from "../src/pluginLog"

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

const auth = {
  account_id: "one",
  email: "same@example.test",
  access_token: "private-access",
  refresh_token: "private-refresh",
  expires_at: "2099-01-01T00:00:00Z",
}

test("ring buffer keeps the newest lines and notifies subscribers", () => {
  const log = createPluginLog(LOG_CAP)
  for (let i = 0; i < LOG_CAP + 5; i++) log.info(`line ${i}`)
  const recent = log.recent()
  expect(recent).toHaveLength(LOG_CAP)
  expect(recent[0]?.message).toBe("line 5")
  expect(recent.at(-1)?.message).toBe(`line ${LOG_CAP + 4}`)
  const seen: string[] = []
  const stop = log.subscribe((line) => seen.push(`${line.level}:${line.message}`))
  log.error("boom")
  stop()
  log.info("after unsubscribe")
  expect(seen).toEqual(["error:boom"])
  expect(log.recent()).toHaveLength(LOG_CAP)
  expect(log.recent().at(-1)?.level).toBe("info")
  expect(log.info("bearer private-access-token").message).toBe("bearer [redacted]")
})

test("quota check failure logs an error line that does not contain a token", async () => {
  const account = parseAccountFile("unused", auth)
  globalThis.fetch = Object.assign(async () => new Response("private-access", { status: 401 }), {
    preconnect: originalFetch.preconnect,
  })
  const result = await checkAccountHealth(account, { saveQuota: async () => {} })
  expect(result.quota).toBe("error")
  const log = createPluginLog()
  logQuotaCheck(log, account, result)
  const line = log.recent().at(-1)
  expect(line?.level).toBe("error")
  expect(line?.message).toContain("error")
  expect(line?.message).not.toContain("private-access")
  expect(line?.message).not.toContain("private-refresh")
  expect(JSON.stringify(line)).not.toContain("private-access")
})

test("unavailable quota is logged as info with its status string", async () => {
  const account = parseAccountFile("unused", { ...auth, client_id: "oaiapp_test" })
  const result = await checkAccountHealth(account, { saveQuota: async () => {} })
  expect(result.quota).toBe("unavailable")
  const log = createPluginLog()
  logQuotaCheck(log, account, {
    ...result,
    message: `${result.message ?? ""} private-access`,
  })
  const line = log.recent().at(-1)
  expect(line?.level).toBe("info")
  expect(line?.message).toContain("unavailable")
  expect(line?.message).not.toContain("private-access")
  expect(line?.message).not.toContain("private-refresh")
})
