export const LOG_CAP = 200

export type PluginLogLevel = "info" | "error"

export type PluginLogLine = {
  timestamp: number
  level: PluginLogLevel
  message: string
}

const BEARER = /bearer\s+\S+/gi
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g

export function redactLogMessage(message: string, secrets: readonly string[] = []) {
  let text = message
  for (const secret of secrets) {
    if (secret.length < 8) continue
    text = text.split(secret).join("[redacted]")
  }
  return text.replace(BEARER, "bearer [redacted]").replace(JWT, "[redacted]").slice(0, 500)
}

export function createPluginLog(cap = LOG_CAP) {
  const lines: PluginLogLine[] = []
  const listeners = new Set<(line: PluginLogLine) => void>()

  function append(level: PluginLogLevel, message: string, secrets?: readonly string[]) {
    const line: PluginLogLine = {
      timestamp: Date.now(),
      level,
      message: redactLogMessage(message, secrets),
    }
    lines.push(line)
    if (lines.length > cap) lines.splice(0, lines.length - cap)
    for (const listener of [...listeners]) {
      try {
        listener(line)
      } catch {
        // A subscriber must not drop later lines.
      }
    }
    return line
  }

  return {
    info(message: string, secrets?: readonly string[]) {
      return append("info", message, secrets)
    },
    error(message: string, secrets?: readonly string[]) {
      return append("error", message, secrets)
    },
    recent() {
      return lines.map((line) => ({ ...line }))
    },
    subscribe(listener: (line: PluginLogLine) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export type PluginLog = ReturnType<typeof createPluginLog>

export function normalizeLogLine(data: unknown): PluginLogLine | undefined {
  if (!data || typeof data !== "object") return undefined
  const row = data as Record<string, unknown>
  const level = row.level === "error" ? "error" : row.level === "info" ? "info" : undefined
  if (!level || typeof row.message !== "string") return undefined
  return {
    timestamp: typeof row.timestamp === "number" ? row.timestamp : Date.now(),
    level,
    message: row.message,
  }
}

/** `unavailable` is a status, not a failure. Tokens passed in are redacted and never written. */
export function logQuotaCheck(
  log: PluginLog,
  account: { email: string; accessToken?: string; refreshToken?: string },
  result: { quota: "updated" | "error" | "unavailable"; message?: string },
) {
  const secrets = [account.accessToken, account.refreshToken].filter((value): value is string => !!value)
  const detail = result.message ? ` (${result.message})` : ""
  const message = `Quota check for ${account.email}: ${result.quota}${detail}`
  if (result.quota === "error") log.error(message, secrets)
  else log.info(message, secrets)
}
