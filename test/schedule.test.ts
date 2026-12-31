import { expect, test } from "bun:test"
import { oneAtATime, parseTime } from "../src/schedule"

test("a job that is still running is skipped, not started twice", async () => {
  let runs = 0
  let release = Promise.withResolvers<void>()
  const job = oneAtATime(async () => {
    runs++
    await release.promise
  })
  const first = job()
  await job()
  expect(runs).toBe(1)
  release.resolve()
  await first
  release = Promise.withResolvers<void>()
  const second = job()
  release.resolve()
  await second
  expect(runs).toBe(2)
})

test("a failed run does not block the next one", async () => {
  let runs = 0
  const job = oneAtATime(async () => {
    runs++
    throw new Error("upstream down")
  })
  await expect(job()).rejects.toThrow("upstream down")
  await expect(job()).rejects.toThrow("upstream down")
  expect(runs).toBe(2)
})

test("dates that are missing or not dates fall back", () => {
  expect(parseTime("2026-12-31T00:00:00Z", 5)).toBe(Date.parse("2026-12-31T00:00:00Z"))
  expect(parseTime(undefined, 5)).toBe(5)
  expect(parseTime("", 5)).toBe(5)
  expect(parseTime("next tuesday", 5)).toBe(5)
})
