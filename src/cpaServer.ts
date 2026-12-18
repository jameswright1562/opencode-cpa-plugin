import { jsonObject } from "./json"

type Cleanup = () => Promise<void>
type Options = {
  port: number
  localToken: string
  fetch(request: Request): Promise<Response>
  startBackground(): Cleanup
  reloadAccounts(): Promise<void>
  assertRestartAllowed?(): void
}

/** Own the CPA listener and its background tasks, or delegate a restart to its owner. */
export function createCpaServer(options: Options) {
  let server: ReturnType<typeof Bun.serve> | undefined
  let cleanup: Cleanup | undefined
  let restartFlight: Promise<void> | undefined
  let stopped = false
  let ownsProxy = false
  const draining = new Set<ReturnType<typeof Bun.serve>>()

  function listen() {
    return Bun.serve({
      hostname: "127.0.0.1",
      port: options.port,
      fetch: async (request) => {
        if (new URL(request.url).pathname !== "/restart") return options.fetch(request)
        if (request.headers.get("authorization") !== `Bearer ${options.localToken}`)
          return Response.json({ error: "Invalid local token" }, { status: 401 })
        if (request.method !== "POST") return Response.json({ error: "Use POST" }, { status: 405 })
        try {
          await restart()
          return Response.json({ restarted: true })
        } catch {
          return Response.json({ error: "CPA server restart failed" }, { status: 503 })
        }
      },
    })
  }

  async function start() {
    try {
      server = listen()
      ownsProxy = true
    } catch {
      const response = await fetch(`http://127.0.0.1:${options.port}/health`, {
        headers: { authorization: `Bearer ${options.localToken}` },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => undefined)
      const health = jsonObject(await response?.json().catch(() => undefined))
      if (!response?.ok || health?.plugin !== "cpa" || health.authenticated !== true)
        throw new Error(`CPA port ${options.port} is already used by another service or configuration.`)
    }
  }

  function startBackground() {
    if (stopped) throw new Error("CPA server is stopping.")
    cleanup = options.startBackground()
  }

  function restart(): Promise<void> {
    if (stopped) return Promise.reject(new Error("CPA server is stopping."))
    if (restartFlight) return restartFlight
    restartFlight = (async () => {
      options.assertRestartAllowed?.()
      if (!ownsProxy) {
        const response = await fetch(`http://127.0.0.1:${options.port}/restart`, {
          method: "POST",
          headers: { authorization: `Bearer ${options.localToken}` },
          signal: AbortSignal.timeout(180_000),
        })
        const result = jsonObject(await response.json())
        if (!response.ok || result?.restarted !== true) throw new Error("CPA owner could not restart.")
        await options.reloadAccounts()
        return
      }
      await cleanup?.()
      cleanup = undefined
      if (stopped) throw new Error("CPA server is stopping.")
      // Close the listener while existing responses drain, including a delegated restart request.
      const previous = server
      if (previous) {
        draining.add(previous)
        void previous.stop(false).finally(() => draining.delete(previous))
      }
      server = undefined
      try {
        server = listen()
        await options.reloadAccounts()
      } finally {
        if (!stopped) startBackground()
      }
    })().finally(() => {
      restartFlight = undefined
    })
    return restartFlight
  }

  async function stop() {
    stopped = true
    await restartFlight?.catch(() => undefined)
    await cleanup?.()
    cleanup = undefined
    await Promise.all([server, ...draining].map((listener) => listener?.stop(true)))
    server = undefined
    draining.clear()
  }

  return { start, startBackground, restart, stop, owned: () => ownsProxy }
}
