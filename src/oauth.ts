/** The ProxyJam authorization server, for a program that can keep no secret. */
import { createHash, randomBytes } from "node:crypto"

import { listenForCallback } from "./callback.ts"
import { type CliError, signInFailed, unavailable } from "./errors.ts"
import { type Answer, isSecure, send } from "./http.ts"
import { isRecord, parseJson } from "./json.ts"

/** What the commands need, and nothing else the server offers. */
export const SCOPES = "catalog:read orders:read wallet:read orders:write"

const TIMEOUT_MS = 10_000

interface Tokens {
  access_token: string
  /** Milliseconds since the epoch. */
  expires_at: number
  refresh_token: string
  scopes: string[]
}

/** What a person allowed this program, and where to renew or end it. */
export interface Grant extends Tokens {
  client_id: string
  token_endpoint: string
  revocation_endpoint?: string
}

interface AuthorizationServer {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  registration_endpoint: string
  revocation_endpoint?: string
}

export interface Approval {
  /** Gets the page the person has to open. */
  onUrl(url: string): void
  timeoutMs: number
}

/**
 * Asks a person, in the browser, for access to `resource`: the answer comes back
 * to a port on this computer. Every sign-in registers a client of its own,
 * because the server keeps one set of permissions per client.
 */
export async function authorize(resource: string, approval: Approval): Promise<Grant> {
  const server = await discover(resource)
  const callback = await listenForCallback(server.issuer)
  try {
    const client_id = await register(server, callback.redirectUri)
    const code_verifier = randomBytes(32).toString("base64url")
    const page = new URL(server.authorization_endpoint)
    for (const [name, value] of Object.entries({
      response_type: "code",
      client_id,
      redirect_uri: callback.redirectUri,
      scope: SCOPES,
      state: callback.state,
      code_challenge: createHash("sha256").update(code_verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource,
    })) {
      page.searchParams.set(name, value)
    }
    approval.onUrl(page.href)
    const answer = await postForm(server.token_endpoint, {
      grant_type: "authorization_code",
      code: await callback.code(approval.timeoutMs),
      redirect_uri: callback.redirectUri,
      client_id,
      code_verifier,
      resource,
    })
    const { token_endpoint, revocation_endpoint } = server
    return {
      client_id,
      token_endpoint,
      ...(revocation_endpoint && { revocation_endpoint }),
      ...readTokens(answer),
    }
  } finally {
    callback.close()
  }
}

/** The grant with new tokens; `null` when the server no longer honours it. */
export async function refresh<G extends Grant>(grant: G, resource: string): Promise<G | null> {
  const answer = await postForm(grant.token_endpoint, {
    grant_type: "refresh_token",
    refresh_token: grant.refresh_token,
    client_id: grant.client_id,
    resource,
  })
  if (answer.status === 400 || answer.status === 401) return null
  return { ...grant, ...readTokens(answer) }
}

export async function revoke(grant: Grant): Promise<void> {
  if (!grant.revocation_endpoint) return
  const { status } = await postForm(grant.revocation_endpoint, {
    token: grant.refresh_token,
    token_type_hint: "refresh_token",
    client_id: grant.client_id,
  })
  if (status >= 400) throw new Error(`revocation answered ${status}`)
}

async function discover(resource: string): Promise<AuthorizationServer> {
  const { origin, pathname } = new URL(resource)
  const described = await getJson(`${origin}/.well-known/oauth-protected-resource${pathname}`)
  const servers = described["authorization_servers"]
  const issuer = secureUrl(Array.isArray(servers) ? servers[0] : undefined)
  if (described["resource"] !== resource) throw badDetails()

  const { origin: issuerOrigin, pathname: issuerPath } = new URL(issuer)
  const found = await getJson(
    `${issuerOrigin}/.well-known/oauth-authorization-server${issuerPath === "/" ? "" : issuerPath}`,
  )
  if (found["issuer"] !== issuer) throw badDetails()
  return {
    issuer,
    authorization_endpoint: secureUrl(found["authorization_endpoint"]),
    token_endpoint: secureUrl(found["token_endpoint"]),
    registration_endpoint: secureUrl(found["registration_endpoint"]),
    ...(found["revocation_endpoint"] !== undefined && {
      revocation_endpoint: secureUrl(found["revocation_endpoint"]),
    }),
  }
}

function secureUrl(value: unknown): string {
  if (typeof value !== "string" || !isSecure(value)) throw badDetails()
  return value
}

function badDetails(): CliError {
  return signInFailed("the server's sign-in details are not valid")
}

async function register(server: AuthorizationServer, redirectUri: string): Promise<string> {
  const answer = await send(
    server.registration_endpoint,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "ProxyJam CLI",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        application_type: "native",
      }),
    },
    TIMEOUT_MS,
  )
  const clientId = readJson(answer)["client_id"]
  if (typeof clientId !== "string") throw signInFailed("the server registered no client")
  return clientId
}

function postForm(url: string, fields: Record<string, string>): Promise<Answer> {
  return send(
    url,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    },
    TIMEOUT_MS,
  )
}

async function getJson(url: string): Promise<Record<string, unknown>> {
  return readJson(await send(url, {}, TIMEOUT_MS))
}

function readJson({ status, body }: Answer): Record<string, unknown> {
  if (status === 429 || status >= 500) {
    throw unavailable(
      `ProxyJam sign-in is not available right now (HTTP ${status})`,
      "Try again in a minute.",
    )
  }
  const value = parseJson(body)
  if (status >= 400 || !isRecord(value)) {
    const reason = isRecord(value) ? (value["error_description"] ?? value["error"]) : undefined
    throw signInFailed(typeof reason === "string" ? reason : `the server answered HTTP ${status}`)
  }
  return value
}

function readTokens(answer: Answer): Tokens {
  const { access_token, refresh_token, expires_in, scope } = readJson(answer)
  if (
    typeof access_token !== "string" ||
    typeof refresh_token !== "string" ||
    typeof expires_in !== "number"
  ) {
    throw signInFailed("the server sent no tokens")
  }
  return {
    access_token,
    refresh_token,
    expires_at: Date.now() + expires_in * 1000,
    scopes: typeof scope === "string" ? scope.split(" ").filter(Boolean) : [],
  }
}
