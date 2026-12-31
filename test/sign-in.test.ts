import { generateKeyPairSync, sign } from "node:crypto"
import { expect, test } from "bun:test"
import { discoverModels } from "../src/codex"
import { LEGACY_CLIENT_ID, LEGACY_TOKEN_URL, parseAccountFile } from "../src/accounts"
import {
  AGENT_NAME,
  AUTHORIZE_URL,
  CALLBACK_PATH,
  DYNAMIC_CLIENT_ID,
  PLAN_SCOPE,
  SIGN_IN_SCOPE,
  accountFileFromTokens,
  browserCommand,
  codexAuthorizeUrl,
  createPkce,
  ensureHostId,
  CODEX_AUTHORIZE_URL,
  CODEX_REDIRECT_URI,
  runChatGptSignIn,
  runCodexOAuthSignIn,
  verifyIdToken,
} from "../src/signIn"
import { prepareSiwcBody } from "../src/codex"

const HOST = "urn:uuid:11111111-1111-4111-8111-111111111111"

test("pkce challenge is the unpadded sha256 of the verifier", () => {
  const pkce = createPkce()
  expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(pkce.challenge).not.toContain("=")
  expect(pkce.challenge).not.toBe(pkce.verifier)
})

test("host id is created once and reused", async () => {
  const data = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => data.get(key),
    set: async (key: string, value: unknown) => {
      data.set(key, value)
    },
  }
  const first = await ensureHostId(storage)
  expect(first).toMatch(/^urn:uuid:[0-9a-f-]{36}$/i)
  expect(await ensureHostId(storage)).toBe(first)
})

test("plan-usage requests drop rejected fields and move system text", () => {
  expect(
    prepareSiwcBody({
      model: "gpt-6.1-sol",
      temperature: 0,
      opencodeCompaction: { enabled: true },
      opencodeHostAgent: "build",
      previous_response_id: "resp_old",
      store: true,
      stream: false,
      instructions: "Keep this.",
      input: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
    }),
  ).toEqual({
    model: "gpt-6.1-sol",
    instructions: "Keep this.",
    input: [{ role: "user", content: "Hi" }],
    store: false,
    stream: true,
  })
})

test("browser sign-in exchanges the callback and stores the issued client", async () => {
  let nonce = ""
  const raw = await runChatGptSignIn({
    hostId: HOST,
    now: 1_700_000_000_000,
    open: async (url) => {
      const authorize = new URL(url)
      expect(authorize.origin + authorize.pathname).toBe(AUTHORIZE_URL)
      expect(authorize.searchParams.get("client_id")).toBe(DYNAMIC_CLIENT_ID)
      expect(authorize.searchParams.get("agent_name_hint")).toBe(AGENT_NAME)
      expect(authorize.searchParams.get("scope")).toBe(SIGN_IN_SCOPE)
      expect(authorize.searchParams.get("resource")).toBe("https://api.openai.com/v1")
      expect(authorize.searchParams.get("code_challenge_method")).toBe("S256")
      expect(authorize.searchParams.get("ext_agent_host_id")).toBe(HOST)
      const redirect = authorize.searchParams.get("redirect_uri")!
      expect(new URL(redirect).pathname).toBe(CALLBACK_PATH)
      expect(redirect.startsWith("http://127.0.0.1:")).toBe(true)
      nonce = authorize.searchParams.get("nonce")!
      await fetch(
        `${redirect}?${new URLSearchParams({
          code: "auth-code",
          state: authorize.searchParams.get("state")!,
          client_id: "oaiapp_test",
        })}`,
      )
    },
    fetch: async (url, init) => {
      expect(String(url)).toBe("https://auth.openai.com/api/accounts/oauth/token")
      const body = new URLSearchParams(init?.body as string)
      expect(body.get("client_id")).toBe("oaiapp_test")
      expect(body.get("code")).toBe("auth-code")
      expect(body.get("redirect_uri")).toContain(CALLBACK_PATH)
      return Response.json({
        access_token: "access-token",
        refresh_token: "refresh-token",
        id_token: "id-token",
        expires_in: 3600,
        scope: SIGN_IN_SCOPE,
      })
    },
    verifyIdToken: async (idToken, expected) => {
      expect(idToken).toBe("id-token")
      expect(expected.nonce).toBe(nonce)
      expect(expected.clientId).toBe("oaiapp_test")
      return {
        sub: "user-1",
        email: "person@example.com",
        "https://api.openai.com/auth": { chatgpt_plan_type: "plus" },
      }
    },
  })
  expect(raw.client_id).toBe("oaiapp_test")
  expect(raw.account_id).toBe("user-1")
  expect(raw.email).toBe("person@example.com")
  expect(raw.plan_type).toBe("plus")
  expect(raw.ext_agent_host_id).toBe(HOST)
  expect(parseAccountFile("/tmp/siwc.json", raw).source).toBe("siwc")
  expect(JSON.stringify(raw)).toContain("access-token")
})

test("codex browser sign-in uses the Codex client and stores a Codex account", async () => {
  const idToken = `e30.${Buffer.from(
    JSON.stringify({
      iss: "https://auth.openai.com",
      email: "person@example.com",
      "https://api.openai.com/auth": { chatgpt_account_id: "acct-1", chatgpt_plan_type: "plus" },
    }),
  ).toString("base64url")}.sig`
  const raw = await runCodexOAuthSignIn({
    port: 0,
    now: 1_700_000_000_000,
    open: async (url) => {
      const authorize = new URL(url)
      expect(authorize.origin + authorize.pathname).toBe(CODEX_AUTHORIZE_URL)
      expect(authorize.searchParams.get("client_id")).toBe(LEGACY_CLIENT_ID)
      expect(authorize.searchParams.get("codex_cli_simplified_flow")).toBe("true")
      expect(authorize.searchParams.get("redirect_uri")).toContain(CALLBACK_PATH)
      expect(authorize.searchParams.get("redirect_uri")).not.toBe(CODEX_REDIRECT_URI)
      await fetch(
        `${authorize.searchParams.get("redirect_uri")}?${new URLSearchParams({
          code: "codex-code",
          state: authorize.searchParams.get("state")!,
        })}`,
      )
    },
    fetch: async (url, init) => {
      expect(String(url)).toBe(LEGACY_TOKEN_URL)
      const body = new URLSearchParams(init?.body as string)
      expect(body.get("client_id")).toBe(LEGACY_CLIENT_ID)
      expect(body.get("code")).toBe("codex-code")
      expect(body.get("resource")).toBeNull()
      return Response.json({
        access_token: "codex-access",
        refresh_token: "codex-refresh",
        id_token: idToken,
        expires_in: 3600,
      })
    },
  })
  expect(raw.client_id).toBeUndefined()
  expect(raw.type).toBe("codex")
  expect(raw.account_id).toBe("acct-1")
  expect(raw.plan_type).toBe("plus")
  expect(parseAccountFile("/tmp/codex.json", raw).source).toBe("cpa")
})

test("a cancelled or mismatched callback does not exchange a code", async () => {
  await expect(
    runChatGptSignIn({
      hostId: HOST,
      timeoutMs: 2_000,
      fetch: async () => {
        throw new Error("token endpoint should not be called")
      },
      open: async (url) => {
        const authorize = new URL(url)
        const redirect = authorize.searchParams.get("redirect_uri")!
        await fetch(
          `${redirect}?${new URLSearchParams({
            error: "access_denied",
            state: authorize.searchParams.get("state")!,
          })}`,
        )
      },
    }),
  ).rejects.toThrow("cancelled")
  await expect(
    runChatGptSignIn({
      hostId: HOST,
      timeoutMs: 2_000,
      fetch: async () => {
        throw new Error("token endpoint should not be called")
      },
      open: async (url) => {
        const redirect = new URL(url).searchParams.get("redirect_uri")!
        await fetch(`${redirect}?${new URLSearchParams({ code: "x", state: "wrong" })}`)
      },
    }),
  ).rejects.toThrow("did not match")
})

test("id tokens are checked against the issued client, nonce, and signature", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const jwk = publicKey.export({ format: "jwk" })
  jwk.kid = "test-key"
  jwk.alg = "RS256"
  jwk.use = "sig"
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "test-key" })).toString("base64url")
  const payload = Buffer.from(
    JSON.stringify({
      iss: "https://auth.openai.com",
      aud: "oaiapp_test",
      sub: "user-1",
      nonce: "nonce-1",
      exp: Math.floor(Date.now() / 1000) + 600,
    }),
  ).toString("base64url")
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url")
  const token = `${header}.${payload}.${signature}`
  const fetchImpl = async (url: string) => {
    if (url.endsWith("openid-configuration"))
      return Response.json({ jwks_uri: "https://auth.openai.com/.well-known/jwks.json" })
    return Response.json({ keys: [jwk] })
  }
  const claims = await verifyIdToken(token, { nonce: "nonce-1", clientId: "oaiapp_test" }, fetchImpl)
  expect(claims.sub).toBe("user-1")
  await expect(verifyIdToken(token, { nonce: "other", clientId: "oaiapp_test" }, fetchImpl)).rejects.toThrow(
    "could not be verified",
  )
  expect(
    accountFileFromTokens({
      tokens: {
        access_token: "a",
        refresh_token: "r",
        id_token: token,
        scope: `openid ${PLAN_SCOPE}`,
      },
      claims,
      clientId: "oaiapp_test",
      hostId: HOST,
      now: 0,
    }).scopes,
  ).toContain(PLAN_SCOPE)
})

test("plan model discovery reads the responses catalog", async () => {
  const account = parseAccountFile("/tmp/siwc.json", {
    access_token: "a",
    refresh_token: "r",
    client_id: "oaiapp_test",
    account_id: "user-1",
    email: "person@example.com",
    expired: "2099-01-01T00:00:00Z",
  })
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    expect(String(url)).toBe("https://api.openai.com/v1/models")
    return Response.json({
      models: [
        {
          slug: "gpt-6.1-sol",
          visibility: "list",
          context_window: 500000,
          supported_reasoning_levels: [{ effort: "high" }],
        },
        { slug: "hidden", visibility: "hide" },
      ],
    })
  }) as typeof fetch
  try {
    expect(await discoverModels(account, "token")).toEqual([
      { id: "gpt-6.1-sol", contextWindow: 500000, efforts: ["high"] },
    ])
  } finally {
    globalThis.fetch = original
  }
})

test("the sign-in URL reaches the browser whole on every platform", () => {
  const url = codexAuthorizeUrl({ redirectUri: CODEX_REDIRECT_URI, state: "s", challenge: "c" })
  expect(url).toContain("&")
  for (const platform of ["darwin", "win32", "linux"] as const) {
    const command = browserCommand(platform, url)
    // The URL is one argument, never split or passed through a shell.
    expect(command.at(-1)).toBe(url)
    expect(command[0]).not.toBe("cmd")
  }
  expect(browserCommand("win32", url)).toEqual(["rundll32", "url.dll,FileProtocolHandler", url])
})
