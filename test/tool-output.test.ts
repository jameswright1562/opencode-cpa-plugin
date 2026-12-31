import { expect, test } from "bun:test"
import { agentEvent, readDays, readEventLimit } from "../src/toolOutput"

test("agent events drop identifying and derivable fields", () => {
  const event = {
    ts: 1,
    accountID: "acct",
    email: "someone@example.test",
    model: "gpt-6.2-sol",
    responseModel: "gpt-6.2-sol",
    reasoningEffort: "high",
    inputTokens: 1000,
    cachedTokens: 900,
    outputTokens: 50,
    reasoningTokens: 10,
    totalTokens: 1050,
    latencyMs: 2000,
    ttftMs: 300,
    statusCode: 200,
    failed: false,
    stream: true,
    sessionID: "ses_123",
    costAvailable: false,
  }
  const trimmed = JSON.parse(JSON.stringify(agentEvent(event)))
  expect(trimmed).toEqual({
    ts: 1,
    accountID: "acct",
    model: "gpt-6.2-sol",
    reasoningEffort: "high",
    statusCode: 200,
    inputTokens: 1000,
    cachedTokens: 900,
    outputTokens: 50,
    reasoningTokens: 10,
    latencyMs: 2000,
    ttftMs: 300,
  })
  const failed = agentEvent({ ...event, failed: true, responseModel: "gpt-6.2-sol-2026" })
  expect(failed.failed).toBe(true)
  expect(failed.responseModel).toBe("gpt-6.2-sol-2026")
})

test("days and limits are whole numbers inside their range", () => {
  expect(readDays(undefined)).toBe(7)
  expect(readDays(30)).toBe(30)
  expect(readDays(0)).toBe(1)
  expect(readDays(10_000)).toBe(365)
  expect(readDays(2.6)).toBe(3)
  expect(readDays(Number.NaN)).toBe(7)
  expect(readDays("30")).toBe(7)
  expect(readEventLimit(undefined)).toBe(20)
  expect(readEventLimit(500)).toBe(100)
  expect(readEventLimit(-3)).toBe(1)
})
