import { expect, test } from "bun:test"
import { dropUndefined } from "../src/json"

test("dropUndefined removes undefined keys deeply so RPC output is strict JSON", () => {
  const input = { id: "a", disabled: undefined, models: ["x"], nested: [{ expiresAt: undefined, n: 1 }] }
  const out = dropUndefined(input)
  expect(out as unknown).toEqual({ id: "a", models: ["x"], nested: [{ n: 1 }] })
  expect("disabled" in out).toBe(false)
  expect(JSON.parse(JSON.stringify(out)) as unknown).toEqual(out as unknown)
})

test("dropUndefined leaves primitives, null and class instances alone", () => {
  class Boxed {
    readonly missing = undefined
  }
  const boxed = new Boxed()
  expect(dropUndefined(null)).toBeNull()
  expect(dropUndefined(3)).toBe(3)
  expect(dropUndefined(boxed)).toBe(boxed)
})
