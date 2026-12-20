import { expect, test } from "bun:test"
import { createCpaServer } from "../src/cpaServer"

function unusedPort() {
  const listener = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() })
  const port = listener.port
  listener.stop(true)
  if (!port) throw new Error("Could not allocate a test port")
  return port
}

test("CPA restarts its listener and background tasks once for concurrent RPC requests", async () => {
  const port = unusedPort()
  let starts = 0
  let stops = 0
  let scans = 0
  const service = createCpaServer({
    port,
    localToken: "test-only",
    fetch: async () => Response.json({ healthy: true }),
    startBackground: () => {
      starts += 1
      return async () => {
        stops += 1
      }
    },
    reloadAccounts: async () => {
      scans += 1
    },
  })
  try {
    await service.start()
    service.startBackground()
    const first = service.restart()
    expect(service.restart()).toBe(first)
    await first
    expect({ starts, stops, scans }).toEqual({ starts: 2, stops: 1, scans: 1 })
    expect(await (await fetch(`http://127.0.0.1:${port}/health`)).json()).toEqual({ healthy: true })
  } finally {
    await service.stop()
  }
  expect(stops).toBe(2)
  await expect(service.restart()).rejects.toThrow("stopping")
})

test("an adopted CPA instance forwards an authenticated restart to its owner", async () => {
  const port = unusedPort()
  let ownerScans = 0
  let adopterScans = 0
  const owner = createCpaServer({
    port,
    localToken: "shared-test-only",
    fetch: async (request) =>
      Response.json({
        plugin: "cpa",
        authenticated: request.headers.get("authorization") === "Bearer shared-test-only",
      }),
    startBackground: () => async () => {},
    reloadAccounts: async () => {
      ownerScans += 1
    },
  })
  const adopter = createCpaServer({
    port,
    localToken: "shared-test-only",
    fetch: async () => new Response(),
    startBackground: () => async () => {},
    reloadAccounts: async () => {
      adopterScans += 1
    },
  })
  try {
    await owner.start()
    owner.startBackground()
    await adopter.start()
    adopter.startBackground()
    expect(adopter.owned()).toBe(false)
    const rejected = await fetch(`http://127.0.0.1:${port}/restart`, { method: "POST" })
    expect(rejected.status).toBe(401)
    expect(ownerScans).toBe(0)
    await adopter.restart()
    expect({ ownerScans, adopterScans }).toEqual({ ownerScans: 1, adopterScans: 1 })
    expect((await fetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true)
  } finally {
    await adopter.stop()
    await owner.stop()
  }
})

test("one survivor takes over a closed listener via recovery or manual restart", async () => {
  async function scenario(manual: boolean) {
    const port = unusedPort()
    let backgrounds = 0
    const create = () =>
      createCpaServer({
        port,
        localToken: "shared-test-only",
        fetch: async () => Response.json({ plugin: "cpa", authenticated: true }),
        startBackground: () => {
          backgrounds++
          return async () => {
            backgrounds--
          }
        },
        reloadAccounts: async () => {},
      })
    const owner = create(),
      adopter = create(),
      other = create()
    try {
      await owner.start()
      await Promise.all([adopter.start(), other.start()])
      adopter.startBackground()
      expect(adopter.recover()).toBeUndefined()
      await owner.stop()
      await (manual ? adopter.restart() : adopter.recover())
      expect(adopter.owned()).toBe(true)
      expect(other.recover()).toBeUndefined()
      expect(other.owned()).toBe(false)
      expect(backgrounds).toBe(1)
      expect((await fetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true)
    } finally {
      await Promise.all([owner.stop(), adopter.stop(), other.stop()])
    }
    expect(backgrounds).toBe(0)
    expect(adopter.recover()).toBeUndefined()
  }
  await scenario(false)
  await scenario(true)
})

test("reload recovers a listener closed during adoption and refuses a different token", async () => {
  const port = unusedPort()
  const options = {
    port,
    localToken: "example",
    fetch: async () => new Response(),
    startBackground: () => async () => {},
    reloadAccounts: async () => {},
  }
  const service = createCpaServer(options)
  const previous = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: () => Response.json({ plugin: "cpa", authenticated: false }),
  })
  const original = globalThis.fetch
  try {
    await expect(service.start()).rejects.toThrow("already used")
    globalThis.fetch = Object.assign(
      async () => {
        await previous.stop(true)
        throw new Error("connection reset")
      },
      { preconnect: original.preconnect },
    )
    await service.start()
    expect(service.owned()).toBe(true)
  } finally {
    globalThis.fetch = original
    await service.stop()
    await previous.stop(true)
  }
})

test("CPA preserves restart errors and supports a later successful retry", async () => {
  const port = unusedPort()
  let fail = true
  let active = 0
  const service = createCpaServer({
    port,
    localToken: "test-only",
    fetch: async () => Response.json({ healthy: true }),
    startBackground: () => {
      active += 1
      return async () => {
        active -= 1
      }
    },
    reloadAccounts: async () => {
      if (fail) throw new Error("Account scan failed")
    },
  })
  try {
    await service.start()
    service.startBackground()
    await expect(service.restart()).rejects.toThrow("Account scan failed")
    expect(active).toBe(1)
    fail = false
    await service.restart()
    expect(active).toBe(1)
    expect((await fetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true)
  } finally {
    await service.stop()
  }
  expect(active).toBe(0)
})
