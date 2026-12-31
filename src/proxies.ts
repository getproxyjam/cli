import { type Dispatcher, fetch, ProxyAgent, Socks5ProxyAgent } from "undici"

import { rootCause, timedOut } from "./http.ts"

export interface Endpoint {
  protocol: "http" | "socks5"
  host: string
  port: number
  username: string | null
  password: string | null
}

export interface ProxyCheck {
  ok: boolean
  exit_ip?: string
  country?: string | null
  latency_ms?: number
  error?: string
}

/** The proxy of an order, or `null` when it has none yet. */
export function endpointOf(order: Record<string, unknown>): Endpoint | null {
  // `get_order` names a mobile proxy's fields without the prefix.
  const prefix = order["type"] === "mobile" ? "" : "proxy_"
  const field = (name: string): unknown => order[prefix + name]
  const [host, port] = [field("host"), field("port")]
  if (typeof host !== "string" || !host || typeof port !== "number") return null
  const text = (value: unknown): string | null => (typeof value === "string" && value) || null
  return {
    protocol: String(field("protocol")).toUpperCase() === "SOCKS5" ? "socks5" : "http",
    host,
    port,
    username: text(field("username")),
    password: text(field("password")),
  }
}

export function formatEndpoint(endpoint: Endpoint, format: "plain" | "url"): string {
  const { protocol, host, port, username, password } = endpoint
  const address = `${host.includes(":") ? `[${host}]` : host}:${port}`
  const login = username === null ? [] : [username, password ?? ""]
  if (format === "plain") return [address, ...login].join(":")
  return `${protocol}://${login.map(encodeURIComponent).join(":")}${login.length ? "@" : ""}${address}`
}

/** Asks `url`, a Cloudflare trace page, through the proxy. Never throws. */
export async function checkProxy(
  endpoint: Endpoint,
  { url, timeoutMs }: { url: string; timeoutMs: number },
): Promise<ProxyCheck> {
  const dispatcher = agent(endpoint, timeoutMs)
  const started = performance.now()
  try {
    const response = await fetch(url, { dispatcher, signal: AbortSignal.timeout(timeoutMs) })
    const page = new Map(
      (await response.text()).split("\n").map((line) => {
        const [name = "", ...value] = line.split("=")
        return [name, value.join("=")]
      }),
    )
    const exit_ip = page.get("ip")
    if (!response.ok || !exit_ip) {
      return { ok: false, error: `The proxy brought an unexpected page (HTTP ${response.status})` }
    }
    return {
      ok: true,
      exit_ip,
      country: page.get("loc") || null,
      latency_ms: Math.round(performance.now() - started),
    }
  } catch (error) {
    return { ok: false, error: reason(error) }
  } finally {
    await dispatcher.destroy()
  }
}

function agent(endpoint: Endpoint, connectTimeout: number): Dispatcher {
  const uri = formatEndpoint(endpoint, "url")
  if (endpoint.protocol === "socks5") return new Socks5ProxyAgent(uri, { connectTimeout })
  return new ProxyAgent({ uri, proxyTunnel: true, connectTimeout })
}

/** Why the proxy failed, in words that cannot hold its login. */
function reason(error: unknown): string {
  const last = rootCause(error)
  const { message, code } = last as NodeJS.ErrnoException
  if (timedOut(last) || code === "UND_ERR_CONNECT_TIMEOUT") {
    return "The proxy did not answer in time"
  }
  const status = /^Proxy response \((\d+)\)/.exec(message)?.[1]
  if (status === "407" || code === "UND_ERR_SOCKS5_AUTH_FAILED") {
    return "The proxy refused the login"
  }
  if (status) return `The proxy answered HTTP ${status}`
  return `Could not connect through the proxy (${code ?? "unknown error"})`
}
