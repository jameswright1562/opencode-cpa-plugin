/**
 * Wraps a background job so a run that is still going makes the next tick skip, rather than starting a second
 * copy. Slow upstreams would otherwise stack quota checks and discovery on top of each other.
 */
export function oneAtATime(job: () => Promise<void>) {
  let running = false
  return async () => {
    if (running) return
    running = true
    try {
      await job()
    } finally {
      running = false
    }
  }
}

/** Milliseconds from an ISO date string, or `fallback` when it is missing or not a date. */
export function parseTime(value: string | undefined, fallback: number) {
  const parsed = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : fallback
}
