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
