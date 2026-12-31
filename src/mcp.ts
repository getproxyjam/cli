import type { Credentials, Session } from "./auth.ts"
import { type CliError, unavailable } from "./errors.ts"
import { type Answer, send } from "./http.ts"
import { isRecord, parseJson, record } from "./json.ts"
import { httpError, toolError } from "./tool-errors.ts"
import { VERSION } from "./version.ts"

const PROTOCOL_VERSION = "2025-11-25"
/** Twice what the server itself waits for the API behind it. */
const CALL_TIMEOUT_MS = 60_000
const CLOSE_TIMEOUT_MS = 2_000

/** The server refused before running anything, so the request may be sent again. */
class NotAccepted extends Error {
  readonly status: number

  constructor(status: number) {
    super(`HTTP ${status}`)
    this.status = status
  }
}

/** The ProxyJam MCP server, as far as calling its tools goes, one call at a time. */
export class McpClient {
  readonly #auth: Session
  readonly #timeoutMs: number
  /** What the last request was signed with. */
  #credentials: Credentials = {}
  /** The headers of the open session. */
  #session: Record<string, string> | undefined
  #lastId = 0

  constructor(auth: Session, timeoutMs: number = CALL_TIMEOUT_MS) {
    this.#auth = auth
    this.#timeoutMs = timeoutMs
  }

  /** The tool's result. A call the server may have run is never sent again. */
  async call(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const result = record(await this.#accepted("tools/call", { name: tool, arguments: args }))
    const { content, isError } = result
    const text = record(Array.isArray(content) ? content[0] : undefined)["text"]
    if (typeof text !== "string") throw noResult()
    if (isError === true) throw toolError(text, this.#auth.rejection())
    const value = parseJson(text)
    if (value === undefined) throw noResult()
    return value
  }

  /** Tells the server the session is over, so that it does not keep it. */
  async close(): Promise<void> {
    if (!this.#session) return
    const headers = { ...this.#credentials, ...this.#session }
    this.#session = undefined
    try {
      await send(this.#auth.server, { method: "DELETE", headers }, CLOSE_TIMEOUT_MS)
    } catch {
      // The server drops an idle session by itself.
    }
  }

  /** One request, made again once with a new token or a new session. */
  async #accepted(method: string, params: unknown): Promise<unknown> {
    try {
      return await this.#request(method, params)
    } catch (error) {
      if (!(error instanceof NotAccepted)) throw error
      this.#session = undefined
      if (error.status === 401) await this.#auth.renew(this.#credentials)
    }
    try {
      return await this.#request(method, params)
    } catch (error) {
      if (!(error instanceof NotAccepted)) throw error
      if (error.status === 401) throw this.#auth.rejection()
      throw unavailable("ProxyJam did not keep the session")
    }
  }

  async #request(method: string, params: unknown): Promise<unknown> {
    this.#credentials = await this.#auth.headers()
    if (!this.#session) await this.#open()
    const id = ++this.#lastId
    return resultOf(await this.#post({ id, method, params }), id)
  }

  async #open(): Promise<void> {
    const id = ++this.#lastId
    const params = {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "proxyjam-cli", version: VERSION },
    }
    const answer = await this.#post({ id, method: "initialize", params })
    const version = record(resultOf(answer, id))["protocolVersion"]
    const session = answer.headers.get("mcp-session-id")
    this.#session = {
      "mcp-protocol-version": typeof version === "string" ? version : PROTOCOL_VERSION,
      ...(session && { "mcp-session-id": session }),
    }
    await this.#post({ method: "notifications/initialized" })
  }

  async #post(message: Record<string, unknown>): Promise<Answer> {
    const answer = await send(
      this.#auth.server,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...this.#credentials,
          ...this.#session,
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      },
      this.#timeoutMs,
    )
    if (answer.status === 401 || answer.status === 404) {
      throw new NotAccepted(answer.status)
    }
    if (answer.status >= 400) throw httpError(answer.status, answer.body)
    return answer
  }
}

/** The JSON-RPC result with this id, from a JSON body or an event stream. */
function resultOf({ headers, body }: Answer, id: number): unknown {
  const stream = headers.get("content-type")?.startsWith("text/event-stream")
  for (const text of stream ? events(body) : [body]) {
    const message = parseJson(text)
    if (!isRecord(message) || message["id"] !== id) continue
    const error = message["error"]
    if (isRecord(error)) throw unavailable(`ProxyJam gave no result: ${String(error["message"])}`)
    return message["result"]
  }
  throw noResult()
}

/** The data of each server-sent event. */
function events(body: string): string[] {
  return body.split(/\r?\n\r?\n/).map((event) =>
    event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n"),
  )
}

function noResult(): CliError {
  return unavailable("ProxyJam sent an answer without a result")
}
