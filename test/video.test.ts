import { afterAll, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createVideoReader,
  findResponse,
  readVideoMaxBytes,
  readVideoViewInput,
  toToolContent,
  VideoAuthError,
  videoFileName,
} from "../src/video"

const root = await mkdtemp(join(tmpdir(), "cpa-video-"))
afterAll(() => rm(root, { recursive: true, force: true }))

const mp4 = join(root, "clip.mp4")
await writeFile(mp4, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]))
const webm = join(root, "clip.webm")
await writeFile(webm, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(32, 2)]))
const text = join(root, "notes.mp4")
await writeFile(text, "not a video at all")

const credentials = { token: "FAKE-TOKEN", accountID: "acct-1" }

function memoryStorage() {
  const values = new Map<string, unknown>()
  return {
    values,
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => {
      values.set(key, value)
    },
  }
}

const viewResult = {
  isError: false,
  content: [
    { type: "text", text: '{"duration_seconds":1.8,"has_audio":true}' },
    { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
    { type: "audio", mimeType: "audio/wav", data: "UklGRg==" },
  ],
}

/** A fake ChatGPT backend. `viewFails` makes the next N video_view calls return an error result. */
function fakeBackend(options: { uploadHost?: string; filesStatus?: number; viewFails?: number } = {}) {
  const calls: { method: string; url: string; headers: Headers; body?: string }[] = []
  let finalizeChecks = 0
  let viewFails = options.viewFails ?? 0
  let uploads = 0
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? "GET"
    const body = typeof init?.body === "string" ? init.body : undefined
    calls.push({ method, url, headers: new Headers(init?.headers), body })
    if (url === "https://chatgpt.com/backend-api/files") {
      if (options.filesStatus) return new Response("", { status: options.filesStatus })
      uploads++
      return Response.json({
        file_id: `file_upload${uploads}`,
        upload_url: `https://${options.uploadHost ?? "store.oaiusercontent.com"}/blob?sig=secret`,
        upload_headers: { "x-ms-version": "2021-08-06", Authorization: "Bearer must-not-forward" },
      })
    }
    if (method === "PUT") return new Response(null, { status: 201 })
    if (url.endsWith("/uploaded")) {
      finalizeChecks++
      return Response.json({ status: finalizeChecks === 1 ? "retry" : "success", download_url: "https://x" })
    }
    if (url === "https://chatgpt.com/backend-api/ps/mcp") {
      if (method === "DELETE") return new Response(null, { status: 200 })
      const message = JSON.parse(body ?? "{}") as { id?: number; method: string }
      if (message.method === "initialize")
        return Response.json(
          { jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18" } },
          { headers: { "mcp-session-id": "session-1" } },
        )
      if (message.id === undefined) return new Response(null, { status: 202 })
      const failing = viewFails > 0
      if (failing) viewFails--
      const result = failing ? { isError: true, content: [{ type: "text", text: "file expired" }] } : viewResult
      const events = [
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}`,
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}`,
      ]
      return new Response(`${events.join("\n\n")}\n\n`, { headers: { "content-type": "text/event-stream" } })
    }
    throw new Error(`unexpected request ${method} ${url}`)
  }) as typeof fetch
  return { fetchImpl, calls }
}

const noSleep = async () => {}

test("first read uploads, later reads of the same file reuse the cached upload", async () => {
  const backend = fakeBackend()
  const storage = memoryStorage()
  const reader = createVideoReader({ storage, fetch: backend.fetchImpl, sleep: noSleep })
  let asked = 0
  const hooks = { beforeUpload: async () => void asked++ }

  const content = await reader.view(credentials, mp4, { path: mp4, start: 0, end: 2 }, hooks)
  expect(content).toEqual([
    { type: "text", text: '{"duration_seconds":1.8,"has_audio":true}' },
    { type: "file", uri: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png", name: "image-1" },
    { type: "file", uri: "data:audio/wav;base64,UklGRg==", mime: "audio/wav", name: "audio-2" },
  ])
  await reader.view(credentials, mp4, { path: mp4, start: 2, end: 4 }, hooks)

  expect(asked).toBe(1)
  expect(backend.calls.filter((call) => call.url.endsWith("/backend-api/files"))).toHaveLength(1)
  const create = JSON.parse(backend.calls.find((call) => call.url.endsWith("/backend-api/files"))!.body!)
  expect(create).toMatchObject({ file_name: "video.mp4", use_case: "codex", codex_action_name: "video_view" })
  const put = backend.calls.find((call) => call.method === "PUT")!
  expect(put.headers.get("authorization")).toBeNull()
  expect(put.headers.get("chatgpt-account-id")).toBeNull()
  expect(put.headers.get("x-ms-blob-type")).toBe("BlockBlob")
  const views = backend.calls.filter((call) => call.body?.includes('"tools/call"'))
  expect(JSON.parse(views[1]!.body!).params.arguments).toEqual({
    source_ref: "sediment://file_upload1",
    start: 2,
    end: 4,
    resolution: 360,
    modalities: ["frames", "audio"],
  })
  expect([...storage.values.keys()]).toHaveLength(1)
})

test("a cached upload that no longer reads is uploaded once more", async () => {
  const backend = fakeBackend({ viewFails: 1 })
  const storage = memoryStorage()
  const reader = createVideoReader({ storage, fetch: backend.fetchImpl, sleep: noSleep })
  const key = await (async () => {
    await createVideoReader({ storage, fetch: fakeBackend().fetchImpl, sleep: noSleep }).view(
      credentials,
      webm,
      { path: webm },
      {
        beforeUpload: async () => {},
      },
    )
    return [...storage.values.keys()][0]!
  })()
  let asked = 0
  const content = await reader.view(credentials, webm, { path: webm }, { beforeUpload: async () => void asked++ })
  expect(content.length).toBeGreaterThan(0)
  expect(asked).toBe(1)
  expect((storage.values.get(key) as { ref: string }).ref).toBe("sediment://file_upload1")
  expect(JSON.parse(backend.calls.find((call) => call.url.endsWith("/backend-api/files"))!.body!).file_name).toBe(
    "video.webm",
  )
})

test("a denied upload permission stops before any bytes leave the machine", async () => {
  const backend = fakeBackend()
  const reader = createVideoReader({ storage: memoryStorage(), fetch: backend.fetchImpl, sleep: noSleep })
  const denied = reader.view(
    credentials,
    mp4,
    { path: mp4 },
    {
      beforeUpload: async () => {
        throw new Error("permission denied")
      },
    },
  )
  await expect(denied).rejects.toThrow("permission denied")
  expect(backend.calls).toEqual([])
})

test("files that are missing, too big, or not MP4/WebM are refused without network calls", async () => {
  const backend = fakeBackend()
  const reader = createVideoReader({ storage: memoryStorage(), fetch: backend.fetchImpl, maxBytes: 10, sleep: noSleep })
  const hooks = { beforeUpload: async () => {} }
  await expect(reader.view(credentials, join(root, "missing.mp4"), { path: "missing.mp4" }, hooks)).rejects.toThrow(
    "No file at",
  )
  await expect(reader.view(credentials, mp4, { path: mp4 }, hooks)).rejects.toThrow("videoMaxBytes limit of 10")
  const unlimited = createVideoReader({ storage: memoryStorage(), fetch: backend.fetchImpl, sleep: noSleep })
  await expect(unlimited.view(credentials, text, { path: text }, hooks)).rejects.toThrow("Only MP4 and WebM")
  expect(backend.calls).toEqual([])
})

test("an upload URL on another host is rejected, and a 401 asks the caller to refresh the sign-in", async () => {
  const hooks = { beforeUpload: async () => {} }
  const evil = fakeBackend({ uploadHost: "evil.example.com" })
  const reader = createVideoReader({ storage: memoryStorage(), fetch: evil.fetchImpl, sleep: noSleep })
  await expect(reader.view(credentials, mp4, { path: mp4 }, hooks)).rejects.toThrow("unexpected host")
  expect(evil.calls.some((call) => call.method === "PUT")).toBe(false)

  const expired = fakeBackend({ filesStatus: 401 })
  const again = createVideoReader({ storage: memoryStorage(), fetch: expired.fetchImpl, sleep: noSleep })
  await expect(again.view(credentials, mp4, { path: mp4 }, hooks)).rejects.toBeInstanceOf(VideoAuthError)
})

test("tool input is checked before anything is read", () => {
  expect(readVideoViewInput({ path: " /tmp/a.mp4 ", start: 1, end: 5, fps: 2, modalities: [] })).toEqual({
    path: "/tmp/a.mp4",
    start: 1,
    end: 5,
    fps: 2,
    resolution: undefined,
    modalities: [],
    cursor: undefined,
  })
  for (const bad of [
    {},
    { path: "" },
    { path: "a.mp4", start: -1 },
    { path: "a.mp4", start: 5, end: 5 },
    { path: "a.mp4", fps: 61 },
    { path: "a.mp4", resolution: 12.5 },
    { path: "a.mp4", modalities: ["frames", "frames"] },
    { path: "a.mp4", modalities: ["video"] },
    { path: "a.mp4", cursor: "" },
  ])
    expect(() => readVideoViewInput(bad)).toThrow()
})

test("hosted results become text and media content, and errors stay readable", () => {
  expect(() => toToolContent({ isError: true, content: [{ type: "text", text: "Upload expired" }] })).toThrow(
    "Video read failed: Upload expired",
  )
  expect(() => toToolContent({ content: [] })).toThrow("returned nothing")
  expect(toToolContent({ content: [{ type: "resource" }, { type: "text", text: "ok" }] })).toEqual([
    { type: "text", text: "ok" },
  ])
})

test("responses are found in JSON or event streams, skipping notifications", () => {
  expect(findResponse('{"jsonrpc":"2.0","id":3,"result":{"a":1}}', 3)).toEqual({
    jsonrpc: "2.0",
    id: 3,
    result: { a: 1 },
  } as never)
  const stream =
    ': keep-alive\n\ndata: {"jsonrpc":"2.0","method":"note"}\n\ndata: {"jsonrpc":"2.0","id":1,"error":{"code":-1}}\n\n'
  expect(findResponse(stream, 1).error).toEqual({ code: -1 })
  expect(() => findResponse(stream, 2)).toThrow("no response")
})

test("file types and the size option", async () => {
  expect(await videoFileName(mp4)).toBe("video.mp4")
  expect(await videoFileName(webm)).toBe("video.webm")
  expect(await videoFileName(text)).toBeUndefined()
  expect(readVideoMaxBytes(1_000)).toBe(1_000)
  for (const bad of [undefined, 0, -5, 1.5, "1000"]) expect(readVideoMaxBytes(bad)).toBeUndefined()
})
