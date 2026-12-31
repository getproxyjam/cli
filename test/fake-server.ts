/** ProxyJam as the CLI sees it: the OAuth server and the MCP server, on one local port. */
import { createHash, randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { TestContext } from "node:test"

export const API_KEY = "pj_test"

export interface ToolCall {
  tool: string
  args: Record<string, unknown>
  credential: string
}

type Tool = (args: Record<string, unknown>) => unknown

/** Thrown by a tool: the text a client gets with `isError: true`. */
export class ToolFailure extends Error {}

/** Thrown by a tool: a JSON-RPC error in place of a result. */
export class ProtocolFailure extends Error {}

export class FakeServer {
  readonly url: string
  /** Every tool call that reached a tool. */
  readonly calls: ToolCall[] = []
  /** Every request, as `METHOD /path`. */
  readonly requests: string[] = []
  readonly registrations: Record<string, unknown>[] = []
  readonly tokenRequests: URLSearchParams[] = []
  readonly revoked: string[] = []
  readonly tools: Record<string, Tool> = {}
  /** MCP sessions opened and not yet closed. */
  readonly sessions = new Map<string, string>()

  accessToken = "access-1"
  refreshToken = "refresh-1"
  /** What the person ticks on the consent screen. */
  granted = "catalog:read orders:read wallet:read orders:write"
  sse = true
  /** Fails the step that ends the opening of an MCP session. */
  refuseInitialized = false
  /** Replaces the whole answer of an endpoint, by path. */
  readonly overrides = new Map<string, (res: ServerResponse) => void>()

  #codes = new Map<string, URLSearchParams>()

  private constructor(origin: string) {
    this.url = `${origin}/mcp`
  }

  static async start(t: TestContext): Promise<FakeServer> {
    let fake: FakeServer | undefined
    const http = createServer((req, res) => {
      fake!.#handle(req, res).catch((error: unknown) => {
        res.writeHead(500).end(String(error))
      })
    })
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done))
    t.after(() => {
      http.closeAllConnections()
      http.close()
    })
    fake = new FakeServer(`http://127.0.0.1:${(http.address() as AddressInfo).port}`)
    return fake
  }

  get origin(): string {
    return new URL(this.url).origin
  }

  /** The browser's part: approve the sign-in, and follow it back to the CLI. */
  async approve(authorizeUrl: string, change: Record<string, string> = {}): Promise<Response> {
    const request = new URL(authorizeUrl).searchParams
    const code = randomUUID()
    this.#codes.set(code, request)
    const back = new URL(request.get("redirect_uri")!)
    const answer = { code, state: request.get("state")!, iss: this.origin, ...change }
    for (const [name, value] of Object.entries(answer)) back.searchParams.set(name, value)
    return fetch(back)
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url!, this.url).pathname
    this.requests.push(`${req.method} ${path}`)
    let body = ""
    for await (const chunk of req) body += chunk

    const override = this.overrides.get(path)
    if (override) return override(res)
    switch (path) {
      case "/.well-known/oauth-protected-resource/mcp":
        return json(res, 200, { resource: this.url, authorization_servers: [this.origin] })
      case "/.well-known/oauth-authorization-server":
        return json(res, 200, {
          issuer: this.origin,
          authorization_endpoint: `${this.origin}/oauth/authorize`,
          token_endpoint: `${this.origin}/oauth/token`,
          registration_endpoint: `${this.origin}/oauth/register`,
          revocation_endpoint: `${this.origin}/oauth/revoke`,
        })
      case "/oauth/register":
        this.registrations.push(JSON.parse(body) as Record<string, unknown>)
        return json(res, 201, { client_id: `client-${this.registrations.length}` })
      case "/oauth/token":
        return this.#token(new URLSearchParams(body), res)
      case "/oauth/revoke":
        this.revoked.push(new URLSearchParams(body).get("token")!)
        return void res.writeHead(200).end()
      case "/mcp":
        return this.#mcp(req, body, res)
      default:
        return void res.writeHead(404).end()
    }
  }

  #token(form: URLSearchParams, res: ServerResponse): void {
    this.tokenRequests.push(form)
    if (form.get("grant_type") === "refresh_token") {
      if (form.get("refresh_token") !== this.refreshToken) {
        return json(res, 400, { error: "invalid_grant" })
      }
    } else {
      const request = this.#codes.get(form.get("code") ?? "")
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url")
      if (
        challenge !== request?.get("code_challenge") ||
        form.get("redirect_uri") !== request.get("redirect_uri") ||
        form.get("resource") !== this.url
      ) {
        return json(res, 400, { error: "invalid_grant" })
      }
    }
    this.accessToken = `access-${randomUUID()}`
    this.refreshToken = `refresh-${randomUUID()}`
    json(res, 200, {
      access_token: this.accessToken,
      refresh_token: this.refreshToken,
      token_type: "Bearer",
      expires_in: 900,
      scope: this.granted,
    })
  }

  #mcp(req: IncomingMessage, body: string, res: ServerResponse): void {
    const credential = req.headers["x-api-key"] ?? req.headers.authorization
    if (credential !== API_KEY && credential !== `Bearer ${this.accessToken}`) {
      return json(res, 401, { error: "invalid_token" })
    }
    const session = req.headers["mcp-session-id"] as string | undefined
    if (req.method === "DELETE") {
      this.sessions.delete(session!)
      return void res.writeHead(200).end()
    }
    const message = JSON.parse(body) as {
      id?: number
      method: string
      params: { name: string; arguments: Record<string, unknown> }
    }
    if (message.method === "initialize") {
      const id = randomUUID()
      this.sessions.set(id, "opened")
      res.setHeader("Mcp-Session-Id", id)
      return this.#answer(res, message.id!, { protocolVersion: "2025-11-25", capabilities: {} })
    }
    if (!session || !this.sessions.has(session)) {
      return json(res, 404, { error: "Session not found" })
    }
    if (message.method === "notifications/initialized") {
      if (this.refuseInitialized) return json(res, 500, { error: "down" })
      this.sessions.set(session, "ready")
      return void res.writeHead(202).end()
    }
    if (this.sessions.get(session) !== "ready") return json(res, 400, { error: "not initialized" })

    const { name, arguments: args } = message.params
    this.calls.push({ tool: name, args, credential: String(credential) })
    try {
      const value = this.tools[name]?.(args) ?? {}
      this.#answer(res, message.id!, {
        content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
      })
    } catch (error) {
      if (error instanceof ProtocolFailure) {
        const failure = { code: 0, message: error.message }
        return json(res, 200, { jsonrpc: "2.0", id: message.id, error: failure })
      }
      if (!(error instanceof ToolFailure)) throw error
      this.#answer(res, message.id!, {
        isError: true,
        content: [{ type: "text", text: error.message }],
      })
    }
  }

  #answer(res: ServerResponse, id: number, result: unknown): void {
    const message = { jsonrpc: "2.0", id, result }
    if (!this.sse) return json(res, 200, message)
    const note = { jsonrpc: "2.0", method: "notifications/message", params: {} }
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(
      `id: 1\ndata: \n\nevent: message\ndata: ${JSON.stringify(note)}\n\n` +
        `event: message\r\ndata: ${JSON.stringify(message)}\r\n\r\n`,
    )
  }
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
}
