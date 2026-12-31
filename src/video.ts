/**
 * Reads videos through OpenAI's hosted Video Understanding tool, the same way Codex CLI does on ChatGPT
 * sign-ins: upload the file to the account, then call `video_understanding.video_view` over Codex Apps MCP.
 * The ChatGPT Codex Responses endpoint rejects the public `video_read` tool, so this is the supported path.
 */
import { open } from "node:fs/promises"

const BACKEND = "https://chatgpt.com/backend-api"
const FILES_URL = `${BACKEND}/files`
const MCP_URL = `${BACKEND}/ps/mcp`
const CONNECTOR_ID = "connector_openai_video_tool"
const VIEW_TOOL = "video_understanding.video_view"
const VIEW_RESOURCE_URI = "/connector_openai_video_tool/implicit_link::connector_openai_video_tool/video_view"
const MCP_PROTOCOL = "2025-06-18"
// The video service sits behind Codex Apps and expects the identity Codex CLI sends.
const MCP_CLIENT = { name: "codex-mcp-client", title: "Codex", version: "0.177.4" }
const CODEX_HEADERS = { "X-OpenAI-Product-Sku": "codex", originator: "codex_cli_rs" }
const UPLOAD_HOSTS = [".blob.core.windows.net", ".oaiusercontent.com"]
// The signed upload URL belongs to another host, so ChatGPT credentials must never go with it.
const BLOCKED_UPLOAD_HEADERS = new Set(["authorization", "cookie", "chatgpt-account-id", "host", "content-length"])
const FINALIZE_ATTEMPTS = 40
const FINALIZE_DELAY_MS = 250

/** The tool's effective name: namespace `cpa` plus `video_view`. */
export const VIDEO_TOOL_ID = "cpa_video_view"

export const VIDEO_VIEW_DESCRIPTION =
  "Watch a video with OpenAI's hosted Video Understanding. Returns metadata, frames and audio for a time window. " +
  "OpenCode cannot attach video to this model, so a video attachment shows 'Attached file: <path>' and a note that " +
  "video input is not supported. That is expected: call this tool with that path. Start with modalities [] for the " +
  "duration and whether there is audio, then read windows, sparse fps for an overview and dense fps for detail. " +
  "The first read of a file uploads it to the session's ChatGPT account."

export const VIDEO_VIEW_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: {
    path: {
      type: "string",
      minLength: 1,
      description: "MP4 or WebM file, as shown after 'Attached file:'. Relative paths start from the session folder.",
    },
    start: { type: "number", minimum: 0, description: "Start in seconds. Defaults to 0." },
    end: {
      type: "number",
      exclusiveMinimum: 0,
      description: "Exclusive end in seconds, at most 10,800 after start. Defaults to about ten minutes.",
    },
    fps: { type: "number", exclusiveMinimum: 0, maximum: 60, description: "Frames per second. Defaults to 1." },
    resolution: {
      type: "integer",
      minimum: 16,
      maximum: 2048,
      description: "Maximum short side in pixels. Defaults to 360.",
    },
    modalities: {
      type: "array",
      items: { type: "string", enum: ["frames", "audio"] },
      uniqueItems: true,
      maxItems: 2,
      description: "What to return. [] gives metadata only. Defaults to frames and audio.",
    },
    cursor: {
      type: "string",
      minLength: 1,
      maxLength: 96,
      description: "next_cursor from the previous read. Keep the other arguments the same.",
    },
  },
} as const

export type VideoViewInput = {
  path: string
  start?: number
  end?: number
  fps?: number
  resolution?: number
  modalities?: ("frames" | "audio")[]
  cursor?: string
}

export type VideoContent = { type: "text"; text: string } | { type: "file"; uri: string; mime: string; name?: string }

export type VideoCredentials = { token: string; accountID: string }

type UploadedVideo = { ref: string; uploadedAt: number }

type Storage = { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }

/** A 401 from ChatGPT. The caller refreshes the sign-in once and tries again. */
export class VideoAuthError extends Error {}

/** A positive whole number of bytes, or no limit. */
export function readVideoMaxBytes(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** Checks the tool input the model sent. Throws a message the model can act on. */
export function readVideoViewInput(raw: unknown): VideoViewInput {
  const input = (raw ?? {}) as Record<string, unknown>
  if (typeof input.path !== "string" || !input.path.trim()) throw new Error("path must be the video file's path")
  const number = (name: string, valid: (value: number) => boolean) => {
    const value = input[name]
    if (value === undefined) return undefined
    if (typeof value !== "number" || !Number.isFinite(value) || !valid(value))
      throw new Error(`${name} is out of range`)
    return value
  }
  const start = number("start", (value) => value >= 0)
  const end = number("end", (value) => value > (start ?? 0))
  const modalities = input.modalities
  if (
    modalities !== undefined &&
    (!Array.isArray(modalities) ||
      modalities.length > 2 ||
      new Set(modalities).size !== modalities.length ||
      modalities.some((entry) => entry !== "frames" && entry !== "audio"))
  )
    throw new Error('modalities must list "frames" and/or "audio" at most once each')
  const cursor = input.cursor
  if (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursor.length > 96))
    throw new Error("cursor must be the next_cursor from the previous read")
  return {
    path: input.path.trim(),
    start,
    end,
    fps: number("fps", (value) => value > 0 && value <= 60),
    resolution: number("resolution", (value) => Number.isInteger(value) && value >= 16 && value <= 2048),
    modalities: modalities as VideoViewInput["modalities"],
    cursor: cursor as string | undefined,
  }
}

/** MP4 has `ftyp` at byte 4; WebM starts with the EBML magic. Returns the upload name or nothing. */
export async function videoFileName(path: string) {
  const handle = await open(path, "r")
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0)
    if (bytesRead >= 8 && buffer.toString("latin1", 4, 8) === "ftyp") return "video.mp4"
    if (bytesRead >= 4 && buffer.readUInt32BE(0) === 0x1a45dfa3) return "video.webm"
    return undefined
  } finally {
    await handle.close()
  }
}

export function createVideoReader(options: {
  storage: Storage
  maxBytes?: number
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}) {
  const fetchImpl = options.fetch ?? fetch
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms))

  async function view(
    credentials: VideoCredentials,
    path: string,
    input: VideoViewInput,
    hooks: { signal?: AbortSignal; beforeUpload(): Promise<void> },
  ): Promise<VideoContent[]> {
    const file = Bun.file(path)
    if (!(await file.exists())) throw new Error(`No file at ${path}`)
    if (options.maxBytes !== undefined && file.size > options.maxBytes)
      throw new Error(`The video is ${file.size} bytes, over the videoMaxBytes limit of ${options.maxBytes}`)
    const name = await videoFileName(path)
    if (!name) throw new Error("Only MP4 and WebM videos can be read")

    const cacheKey = `video/${credentials.accountID}/${await fileDigest(path)}`
    const cached = (await options.storage.get(cacheKey)) as UploadedVideo | undefined
    if (cached?.ref) {
      try {
        return await readWindow(credentials, cached.ref, input, hooks.signal)
      } catch (error) {
        // The upload may have expired upstream. One fresh upload replaces it.
        if (error instanceof VideoAuthError) throw error
      }
    }
    await hooks.beforeUpload()
    const ref = await upload(credentials, path, name, file.size, hooks.signal)
    await options.storage.set(cacheKey, { ref, uploadedAt: Date.now() } satisfies UploadedVideo)
    return readWindow(credentials, ref, input, hooks.signal)
  }

  async function upload(credentials: VideoCredentials, path: string, name: string, size: number, signal?: AbortSignal) {
    const created = (await postJson(
      credentials,
      FILES_URL,
      {
        file_name: name,
        file_size: size,
        use_case: "codex",
        codex_connector_id: CONNECTOR_ID,
        codex_action_name: "video_view",
        codex_model: "gpt-6.3-astra",
      },
      signal,
    )) as { file_id?: unknown; upload_url?: unknown; upload_headers?: unknown }
    if (typeof created.file_id !== "string" || !/^file[a-zA-Z0-9_-]+$/.test(created.file_id))
      throw new Error("Video upload was not accepted")
    await putBlob(signedUploadUrl(created.upload_url), uploadHeaders(created.upload_headers), path, signal)
    await finalize(credentials, created.file_id, signal)
    return `sediment://${created.file_id}`
  }

  async function putBlob(url: URL, headers: Record<string, string>, path: string, signal?: AbortSignal) {
    const res = await fetchImpl(url, {
      method: "PUT",
      headers: { ...headers, "x-ms-blob-type": "BlockBlob" },
      body: Bun.file(path),
      redirect: "error",
      signal,
    })
    if (!res.ok) throw new Error(`Video upload to ${url.hostname} failed with HTTP ${res.status}`)
  }

  async function finalize(credentials: VideoCredentials, fileID: string, signal?: AbortSignal) {
    /* oxlint-disable no-await-in-loop -- Each check waits for the upload to finish processing. */
    for (let attempt = 0; attempt < FINALIZE_ATTEMPTS; attempt++) {
      const status = (await postJson(credentials, `${FILES_URL}/${fileID}/uploaded`, {}, signal)) as {
        status?: unknown
        error_message?: unknown
      }
      if (status.status === "success") return
      if (status.status !== "retry")
        throw new Error(
          `Video upload failed: ${typeof status.error_message === "string" ? status.error_message : "unknown error"}`,
        )
      await sleep(FINALIZE_DELAY_MS)
    }
    /* oxlint-enable no-await-in-loop */
    throw new Error("Video upload is still processing. Try again shortly.")
  }

  async function readWindow(credentials: VideoCredentials, ref: string, input: VideoViewInput, signal?: AbortSignal) {
    const session = createMcpSession(credentials, fetchImpl, signal)
    try {
      await session.initialize()
      const result = await session.call(VIEW_TOOL, VIEW_RESOURCE_URI, viewArguments(ref, input))
      return toToolContent(result)
    } finally {
      await session.close()
    }
  }

  async function postJson(credentials: VideoCredentials, url: string, body: unknown, signal?: AbortSignal) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { ...authHeaders(credentials), "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    })
    if (res.status === 401) throw new VideoAuthError("ChatGPT sign-in was rejected")
    if (!res.ok) throw new Error(`ChatGPT files request failed with HTTP ${res.status}`)
    return res.json() as Promise<unknown>
  }

  return { view }
}

function viewArguments(ref: string, input: VideoViewInput) {
  return {
    source_ref: ref,
    start: input.start ?? 0,
    ...(input.end === undefined ? {} : { end: input.end }),
    ...(input.fps === undefined ? {} : { fps: input.fps }),
    resolution: input.resolution ?? 360,
    modalities: input.modalities ?? ["frames", "audio"],
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
  }
}

function authHeaders(credentials: VideoCredentials) {
  return { Authorization: `Bearer ${credentials.token}`, "ChatGPT-Account-ID": credentials.accountID }
}

function signedUploadUrl(raw: unknown) {
  if (typeof raw !== "string") throw new Error("Video upload was not accepted")
  const url = new URL(raw)
  if (url.protocol !== "https:" || !UPLOAD_HOSTS.some((suffix) => url.hostname.endsWith(suffix)))
    throw new Error("Video upload pointed at an unexpected host")
  return url
}

function uploadHeaders(raw: unknown) {
  if (!raw || typeof raw !== "object") return {}
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(
      ([name, value]) => typeof value === "string" && !BLOCKED_UPLOAD_HEADERS.has(name.toLowerCase()),
    ),
  ) as Record<string, string>
}

/** Streams the file so large videos are hashed without loading them into memory. */
async function fileDigest(path: string) {
  const hasher = new Bun.CryptoHasher("sha256")
  const reader = Bun.file(path).stream().getReader()
  /* oxlint-disable no-await-in-loop -- Chunks arrive one after another. */
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) hasher.update(chunk.value)
  /* oxlint-enable no-await-in-loop */
  return hasher.digest("hex")
}

type McpContent = { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown }
type McpToolResult = { isError?: unknown; content?: unknown }

/** Turns the hosted tool's text, image and audio blocks into OpenCode tool content. */
export function toToolContent(result: McpToolResult): VideoContent[] {
  const blocks = Array.isArray(result.content) ? (result.content as McpContent[]) : []
  const text = blocks.flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
  if (result.isError === true) throw new Error(`Video read failed: ${text.join(" ").slice(0, 300) || "no details"}`)
  let media = 0
  const content = blocks.flatMap((block): VideoContent[] => {
    if (block.type === "text" && typeof block.text === "string") return [{ type: "text", text: block.text }]
    if (
      (block.type === "image" || block.type === "audio") &&
      typeof block.data === "string" &&
      typeof block.mimeType === "string"
    ) {
      media++
      return [
        {
          type: "file",
          uri: `data:${block.mimeType};base64,${block.data}`,
          mime: block.mimeType,
          name: `${block.type}-${media}`,
        },
      ]
    }
    return []
  })
  if (!content.length) throw new Error("Video read returned nothing")
  return content
}

function createMcpSession(credentials: VideoCredentials, fetchImpl: typeof fetch, signal?: AbortSignal) {
  const headers: Record<string, string> = { ...authHeaders(credentials), ...CODEX_HEADERS }
  let nextID = 0

  async function send(body: unknown) {
    const res = await fetchImpl(MCP_URL, {
      method: "POST",
      headers: { ...headers, Accept: "text/event-stream, application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    })
    const session = res.headers.get("mcp-session-id")
    if (session && !headers["Mcp-Session-Id"]) headers["Mcp-Session-Id"] = session
    if (res.status === 401) throw new VideoAuthError("ChatGPT sign-in was rejected")
    if (!res.ok) throw new Error(`Video service request failed with HTTP ${res.status}`)
    return res.text()
  }

  async function request(method: string, params: unknown) {
    const id = nextID++
    const message = findResponse(await send({ jsonrpc: "2.0", id, method, params }), id)
    if (message.error) throw new Error(`Video service error: ${JSON.stringify(message.error).slice(0, 300)}`)
    return (message.result ?? {}) as Record<string, unknown>
  }

  return {
    async initialize() {
      const result = await request("initialize", {
        capabilities: {},
        protocolVersion: MCP_PROTOCOL,
        clientInfo: MCP_CLIENT,
      })
      headers["MCP-Protocol-Version"] =
        typeof result.protocolVersion === "string" ? result.protocolVersion : MCP_PROTOCOL
      await send({ jsonrpc: "2.0", method: "notifications/initialized" })
    },
    call(name: string, resourceURI: string, args: unknown) {
      return request("tools/call", {
        name,
        arguments: args,
        _meta: {
          _codex_apps: { resource_uri: resourceURI, contains_mcp_source: true, call_id: `call_${crypto.randomUUID()}` },
        },
      }) as Promise<McpToolResult>
    },
    async close() {
      if (!headers["Mcp-Session-Id"] || signal?.aborted) return
      await fetchImpl(MCP_URL, { method: "DELETE", headers, redirect: "error" }).catch(() => undefined)
    },
  }
}

/** Finds the JSON-RPC response for `id` in a JSON body or an event stream, skipping server notifications. */
export function findResponse(body: string, id: number): { result?: unknown; error?: unknown } {
  const candidates = body.trimStart().startsWith("{")
    ? [body]
    : body.split(/\r?\n\r?\n/).map((event) =>
        event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n"),
      )
  for (const candidate of candidates) {
    try {
      const message = JSON.parse(candidate) as { id?: unknown; result?: unknown; error?: unknown }
      if (message.id === id && (message.result !== undefined || message.error !== undefined)) return message
    } catch {
      // Not JSON: a comment or keep-alive event.
    }
  }
  throw new Error("Video service sent no response")
}
