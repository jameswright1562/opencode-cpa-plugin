/** Narrow untrusted JSON before reading fields. */
export function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function jsonNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * The server encodes RPC output as strict JSON and answers 500 when it meets an explicit `undefined`
 * ("Expected JSON value"). Optional fields must be absent, not `undefined`, so drop those keys from plain
 * objects and arrays. Anything that is not a plain object or array is returned untouched.
 */
export function dropUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => dropUndefined(item)) as T
  if (value === null || typeof value !== "object") return value
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) if (item !== undefined) out[key] = dropUndefined(item)
  return out as T
}
