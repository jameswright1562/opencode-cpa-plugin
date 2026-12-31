import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type JsonWebKey } from "node:crypto"
import { spawn } from "node:child_process"
import { LEGACY_CLIENT_ID, LEGACY_TOKEN_URL, SIWC_TOKEN_URL } from "./accounts"

export const DYNAMIC_CLIENT_ID = "dynamic_agent_client"
export const AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize"
export const CODEX_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize"
export const CODEX_REDIRECT_URI = "http://localhost:1455/auth/callback"
export const CODEX_CALLBACK_PORT = 1455
export const RESOURCE = "https://api.openai.com/v1"
export const AGENT_NAME = "opencode-cpa-plugin"
export const CALLBACK_PATH = "/auth/callback"
export const PLAN_SCOPE = "chatgpt.tokens.use.direct"
export const SIGN_IN_SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
const HOST_KEY = "siwc.hostId"
const HOST_ID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const OPENID_CONFIG = "https://auth.openai.com/.well-known/openid-configuration"

type Storage = { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>
type TokenResponse = {
  access_token: string
  refresh_token: string
  id_token: string
  expires_in?: number
  scope: string
}
type Verify = (idToken: string, expected: { nonce: string; clientId: string }) => Promise<Record<string, unknown>>

export type SignInOptions = {
  hostId: string
  clientId?: string
  idTokenHint?: string
  loginHint?: string
  fetch?: FetchLike
  open?: (url: string) => void | Promise<void>
  verifyIdToken?: Verify
  timeoutMs?: number
  now?: number
}

export async function ensureHostId(storage: Storage) {
  const current = await storage.get(HOST_KEY)
  if (typeof current === "string" && HOST_ID.test(current)) return current
  const created = `urn:uuid:${crypto.randomUUID()}`
  await storage.set(HOST_KEY, created)
  return created
}

export function createPkce() {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  return { verifier, challenge }
}

export function authorizeUrl(input: {
  clientId: string
  redirectUri: string
  state: string
  nonce: string
  challenge: string
  hostId: string
  idTokenHint?: string
  loginHint?: string
}) {
  const params = new URLSearchParams({
    client_id: input.clientId,
    response_type: "code",
    redirect_uri: input.redirectUri,
    scope: SIGN_IN_SCOPE,
    resource: RESOURCE,
    state: input.state,
    nonce: input.nonce,
    code_challenge_method: "S256",
    code_challenge: input.challenge,
    ext_agent_host_id: input.hostId,
  })
  if (input.clientId === DYNAMIC_CLIENT_ID) params.set("agent_name_hint", AGENT_NAME)
  if (input.idTokenHint) params.set("id_token_hint", input.idTokenHint)
  if (input.loginHint) params.set("login_hint", input.loginHint)
  return `${AUTHORIZE_URL}?${params}`
}

/** Browser sign-in. Returns a credential object with no token strings in thrown errors. */
export async function runChatGptSignIn(options: SignInOptions): Promise<Record<string, unknown>> {
  if (!HOST_ID.test(options.hostId)) throw new Error("ChatGPT sign-in is missing a host id.")
  const fetchImpl = options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init))
  const open = options.open ?? openSystemBrowser
  const verifyToken = options.verifyIdToken ?? verifyIdToken
  const clientId = options.clientId && options.clientId !== DYNAMIC_CLIENT_ID ? options.clientId : DYNAMIC_CLIENT_ID
  const pkce = createPkce()
  const state = randomBytes(32).toString("base64url")
  const nonce = randomBytes(32).toString("base64url")
  let settled = false
  const { promise: callback, resolve: finish, reject: fail } = Promise.withResolvers<URLSearchParams>()
  void callback.catch(() => undefined)
  const settle = (error?: Error, params?: URLSearchParams) => {
    if (settled) return
    settled = true
    if (error) fail(error)
    else finish(params!)
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname !== CALLBACK_PATH) return new Response("Not found", { status: 404 })
      if (!sameSecret(url.searchParams.get("state"), state)) {
        const message = "Sign-in response did not match this attempt."
        settle(new Error(message))
        return html(message)
      }
      const error = url.searchParams.get("error")
      if (error) {
        const message =
          error === "access_denied" ? "ChatGPT sign-in was cancelled." : "ChatGPT sign-in was not completed."
        settle(new Error(message))
        return html(message)
      }
      const code = url.searchParams.get("code")
      if (!code || code.length > 2048) {
        const message = "ChatGPT sign-in did not return an authorization code."
        settle(new Error(message))
        return html(message)
      }
      settle(undefined, url.searchParams)
      return html("ChatGPT sign-in complete. Return to OpenCode.")
    },
  })

  const redirectUri = `http://127.0.0.1:${server.port}${CALLBACK_PATH}`
  const url = authorizeUrl({
    clientId,
    redirectUri,
    state,
    nonce,
    challenge: pkce.challenge,
    hostId: options.hostId,
    idTokenHint: options.idTokenHint,
    loginHint: options.loginHint,
  })
  const timer = setTimeout(() => settle(new Error("Sign-in timed out. Try again.")), options.timeoutMs ?? 180_000)
  try {
    await open(url)
    const params = await callback
    const issued = issuedClientId(clientId, params.get("client_id"))
    const tokens = await exchangeCode({
      fetchImpl,
      code: params.get("code")!,
      clientId: issued,
      redirectUri,
      verifier: pkce.verifier,
    })
    const claims = await verifyToken(tokens.id_token, { nonce, clientId: issued })
    return accountFileFromTokens({
      tokens,
      claims,
      clientId: issued,
      hostId: options.hostId,
      now: options.now,
    })
  } finally {
    clearTimeout(timer)
    server.stop(true)
  }
}

export function codexAuthorizeUrl(input: { redirectUri: string; state: string; challenge: string }) {
  const params = new URLSearchParams({
    client_id: LEGACY_CLIENT_ID,
    response_type: "code",
    redirect_uri: input.redirectUri,
    scope: "openid email profile offline_access",
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    prompt: "login",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
  })
  return `${CODEX_AUTHORIZE_URL}?${params}`
}

export type CodexSignInOptions = {
  fetch?: FetchLike
  open?: (url: string) => void | Promise<void>
  timeoutMs?: number
  now?: number
  port?: number
}

/** Codex browser login. The saved file has no client_id, so requests stay on the Codex route. */
export async function runCodexOAuthSignIn(options: CodexSignInOptions = {}): Promise<Record<string, unknown>> {
  const fetchImpl = options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init))
  const open = options.open ?? openSystemBrowser
  const pkce = createPkce()
  const state = randomBytes(32).toString("base64url")
  const fixedPort = options.port === undefined
  let settled = false
  const { promise: callback, resolve: finish, reject: fail } = Promise.withResolvers<URLSearchParams>()
  void callback.catch(() => undefined)
  const settle = (error?: Error, params?: URLSearchParams) => {
    if (settled) return
    settled = true
    if (error) fail(error)
    else finish(params!)
  }

  let server: ReturnType<typeof Bun.serve>
  try {
    server = Bun.serve({
      hostname: fixedPort ? "localhost" : "127.0.0.1",
      port: options.port ?? CODEX_CALLBACK_PORT,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname !== CALLBACK_PATH) return new Response("Not found", { status: 404 })
        if (!sameSecret(url.searchParams.get("state"), state)) {
          const message = "Sign-in response did not match this attempt."
          settle(new Error(message))
          return html(message)
        }
        const error = url.searchParams.get("error")
        if (error) {
          const message =
            error === "access_denied" ? "Codex sign-in was cancelled." : "Codex sign-in was not completed."
          settle(new Error(message))
          return html(message)
        }
        const code = url.searchParams.get("code")
        if (!code || code.length > 2048) {
          const message = "Codex sign-in did not return an authorization code."
          settle(new Error(message))
          return html(message)
        }
        settle(undefined, url.searchParams)
        return html("Codex sign-in complete. Return to OpenCode.")
      },
    })
  } catch {
    throw new Error("Codex sign-in needs port 1455 free. Close anything else using it and try again.")
  }

  const redirectUri = fixedPort ? CODEX_REDIRECT_URI : `http://127.0.0.1:${server.port}${CALLBACK_PATH}`
  const url = codexAuthorizeUrl({ redirectUri, state, challenge: pkce.challenge })
  const timer = setTimeout(() => settle(new Error("Sign-in timed out. Try again.")), options.timeoutMs ?? 180_000)
  try {
    await open(url)
    const params = await callback
    const tokens = await exchangeCodexCode({
      fetchImpl,
      code: params.get("code")!,
      redirectUri,
      verifier: pkce.verifier,
    })
    return codexAccountFile({ tokens, now: options.now })
  } finally {
    clearTimeout(timer)
    server.stop(true)
  }
}

/**
 * The command that opens `url` in the default browser. On Windows, `cmd /c start` treats every `&` in the
 * sign-in URL as a command separator and opens a cut-down URL, so the URL goes to rundll32 untouched.
 */
export function browserCommand(platform: NodeJS.Platform, url: string): [string, ...string[]] {
  if (platform === "darwin") return ["open", url]
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url]
  return ["xdg-open", url]
}

export function openSystemBrowser(url: string): Promise<void> {
  if (!url.startsWith(`${AUTHORIZE_URL}?`) && !url.startsWith(`${CODEX_AUTHORIZE_URL}?`))
    return Promise.reject(new Error("Refusing to open an unexpected sign-in URL."))
  const command = browserCommand(process.platform, url)
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { windowsHide: true, stdio: "ignore" })
    child.once("error", () => reject(new Error("ChatGPT sign-in could not open the browser.")))
    child.once("spawn", () => {
      child.unref()
      resolve()
    })
  })
}

export async function verifyIdToken(
  idToken: string,
  expected: { nonce: string; clientId: string; now?: number },
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
) {
  const parts = idToken.split(".")
  if (parts.length !== 3) throw new Error("ChatGPT sign-in token could not be verified.")
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string]
  let header: { alg?: unknown; kid?: unknown }
  let claims: Record<string, unknown>
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"))
    claims = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"))
  } catch {
    throw new Error("ChatGPT sign-in token could not be verified.")
  }
  if ((header.alg !== "RS256" && header.alg !== "ES256") || typeof header.kid !== "string")
    throw new Error("ChatGPT sign-in token could not be verified.")
  const key = await jwkFor(header.kid, fetchImpl)
  const signature = Buffer.from(encodedSignature, "base64url")
  const data = Buffer.from(`${encodedHeader}.${encodedPayload}`)
  const publicKey = createPublicKey({ key, format: "jwk" })
  const valid =
    header.alg === "RS256"
      ? verify("RSA-SHA256", data, publicKey, signature)
      : verify("sha256", data, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature)
  if (!valid) throw new Error("ChatGPT sign-in token could not be verified.")
  const now = expected.now ?? Date.now()
  const audience = claims.aud
  const audiences = typeof audience === "string" ? [audience] : Array.isArray(audience) ? audience : []
  if (
    claims.iss !== "https://auth.openai.com" ||
    !audiences.includes(expected.clientId) ||
    claims.nonce !== expected.nonce ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    typeof claims.exp !== "number" ||
    claims.exp * 1000 + 60_000 <= now
  )
    throw new Error("ChatGPT sign-in token could not be verified.")
  return claims
}

export function accountFileFromTokens(input: {
  tokens: TokenResponse
  claims: Record<string, unknown>
  clientId: string
  hostId: string
  now?: number
}) {
  if (!input.tokens.scope.split(" ").includes(PLAN_SCOPE)) throw new Error("ChatGPT plan usage was not granted.")
  const sub = input.claims.sub
  if (typeof sub !== "string" || !sub || sub === "__proto__" || sub === "constructor" || sub === "prototype")
    throw new Error("ChatGPT sign-in did not include an account id.")
  const auth = input.claims["https://api.openai.com/auth"]
  const plan =
    auth && typeof auth === "object" && typeof (auth as { chatgpt_plan_type?: unknown }).chatgpt_plan_type === "string"
      ? (auth as { chatgpt_plan_type: string }).chatgpt_plan_type
      : "unknown"
  const email = typeof input.claims.email === "string" && input.claims.email ? input.claims.email : "unknown"
  const now = input.now ?? Date.now()
  const expiresIn = typeof input.tokens.expires_in === "number" ? input.tokens.expires_in : 3600
  return {
    access_token: input.tokens.access_token,
    refresh_token: input.tokens.refresh_token,
    id_token: input.tokens.id_token,
    account_id: sub,
    email,
    plan_type: plan,
    expired: new Date(now + expiresIn * 1000).toISOString(),
    client_id: input.clientId,
    ext_agent_host_id: input.hostId,
    scopes: input.tokens.scope.split(" ").filter(Boolean),
    subject: sub,
    issuer: "https://auth.openai.com",
  }
}

let jwksCache: { expires: number; keys: JsonWebKey[] } | undefined

async function jwkFor(kid: string, fetchImpl: FetchLike) {
  const load = async (force: boolean) => {
    if (!force && jwksCache && jwksCache.expires > Date.now()) return jwksCache.keys
    const configRes = await fetchImpl(OPENID_CONFIG, { signal: AbortSignal.timeout(15_000) })
    if (!configRes.ok) throw new Error("ChatGPT sign-in token could not be verified.")
    const config = (await configRes.json()) as { jwks_uri?: unknown }
    if (typeof config.jwks_uri !== "string" || !config.jwks_uri.startsWith("https://auth.openai.com/"))
      throw new Error("ChatGPT sign-in token could not be verified.")
    const keysRes = await fetchImpl(config.jwks_uri, { signal: AbortSignal.timeout(15_000) })
    if (!keysRes.ok) throw new Error("ChatGPT sign-in token could not be verified.")
    const body = (await keysRes.json()) as { keys?: JsonWebKey[] }
    const keys = Array.isArray(body.keys) ? body.keys : []
    jwksCache = { expires: Date.now() + 3_600_000, keys }
    return keys
  }
  const cached = (await load(false)).find((key) => key.kid === kid)
  if (cached) return cached
  const fresh = (await load(true)).find((key) => key.kid === kid)
  if (!fresh) throw new Error("ChatGPT sign-in token could not be verified.")
  return fresh
}

function issuedClientId(requested: string, returned: string | null) {
  if (requested === DYNAMIC_CLIENT_ID) {
    if (!returned || returned === DYNAMIC_CLIENT_ID)
      throw new Error("ChatGPT sign-in did not finish client registration.")
    return returned
  }
  if (returned && returned !== requested)
    throw new Error("ChatGPT sign-in returned a different client than this account.")
  return requested
}

async function exchangeCode(input: {
  fetchImpl: FetchLike
  code: string
  clientId: string
  redirectUri: string
  verifier: string
}): Promise<TokenResponse> {
  const res = await input.fetchImpl(SIWC_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: input.clientId,
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
      resource: RESOURCE,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error("Sign-in code was rejected. Start again.")
  const body = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined
  if (
    !body ||
    typeof body.access_token !== "string" ||
    typeof body.refresh_token !== "string" ||
    typeof body.id_token !== "string" ||
    typeof body.scope !== "string"
  )
    throw new Error("ChatGPT sign-in did not return credentials.")
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    id_token: body.id_token,
    expires_in: typeof body.expires_in === "number" ? body.expires_in : undefined,
    scope: body.scope,
  }
}

async function exchangeCodexCode(input: { fetchImpl: FetchLike; code: string; redirectUri: string; verifier: string }) {
  const res = await input.fetchImpl(LEGACY_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: LEGACY_CLIENT_ID,
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.verifier,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error("Sign-in code was rejected. Start again.")
  const body = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined
  if (
    !body ||
    typeof body.access_token !== "string" ||
    typeof body.refresh_token !== "string" ||
    typeof body.id_token !== "string"
  )
    throw new Error("Codex sign-in did not return credentials.")
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    id_token: body.id_token,
    expires_in: typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600,
  }
}

function codexAccountFile(input: {
  tokens: { access_token: string; refresh_token: string; id_token: string; expires_in: number }
  now?: number
}) {
  const payload = input.tokens.id_token.split(".")[1]
  if (!payload) throw new Error("Codex sign-in did not return an account.")
  let claims: Record<string, unknown>
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>
  } catch {
    throw new Error("Codex sign-in did not return an account.")
  }
  if (claims.iss !== "https://auth.openai.com") throw new Error("Codex sign-in did not return an account.")
  const auth = claims["https://api.openai.com/auth"]
  const accountID =
    auth && typeof auth === "object" ? (auth as { chatgpt_account_id?: unknown }).chatgpt_account_id : undefined
  if (typeof accountID !== "string" || !accountID || accountID === "__proto__" || accountID === "constructor")
    throw new Error("Codex sign-in did not include an account id.")
  const plan =
    auth && typeof auth === "object" && typeof (auth as { chatgpt_plan_type?: unknown }).chatgpt_plan_type === "string"
      ? (auth as { chatgpt_plan_type: string }).chatgpt_plan_type
      : "free"
  const email = typeof claims.email === "string" && claims.email ? claims.email : "unknown"
  const now = input.now ?? Date.now()
  return {
    type: "codex",
    access_token: input.tokens.access_token,
    refresh_token: input.tokens.refresh_token,
    id_token: input.tokens.id_token,
    account_id: accountID,
    email,
    plan_type: plan,
    expired: new Date(now + input.tokens.expires_in * 1000).toISOString(),
    last_refresh: new Date(now).toISOString(),
  }
}

function sameSecret(left: string | null, right: string) {
  if (!left) return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function html(message: string) {
  const safe = message.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!)
  return new Response(`<!doctype html><meta charset="utf-8"><title>CPA</title><p>${safe}</p>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  })
}
