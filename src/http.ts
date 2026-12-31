import { EnvHttpProxyAgent, fetch, type Headers } from "undici"

import { CliError, EXIT } from "./errors.ts"
import { VERSION } from "./version.ts"

export interface Answer {
  status: number
  headers: Headers
  body: string
}

/** Cloud sandboxes reach the internet only through HTTPS_PROXY. */
const dispatcher = new EnvHttpProxyAgent()

/** One HTTP request with its whole answer; no answer is `EXIT.unavailable`. */
export async function send(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  timeoutMs: number,
): Promise<Answer> {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { "user-agent": `proxyjam-cli/${VERSION}`, ...init.headers },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      dispatcher,
    })
    return { status: response.status, headers: response.headers, body: await response.text() }
  } catch (error) {
    const { host } = new URL(url)
    throw timedOut(error)
      ? new CliError(EXIT.unavailable, "timeout", `${host} did not answer in time`)
      : new CliError(EXIT.unavailable, "network", `Could not reach ${host}: ${reason(error)}`)
  }
}

export function timedOut(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError"
}

/** Whether a credential may travel to `url`: https, or this computer, and no login in it. */
export function isSecure(url: string): boolean {
  if (!URL.canParse(url)) return false
  const { protocol, hostname, username, password } = new URL(url)
  if (username || password) return false
  return (
    protocol === "https:" ||
    (protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(hostname))
  )
}

/** `fetch` says only "fetch failed"; what happened is in the innermost cause. */
export function rootCause(error: unknown): unknown {
  let last = error
  while (last instanceof Error && last.cause) last = last.cause
  return last
}

function reason(error: unknown): string {
  const last = rootCause(error)
  return last instanceof Error ? last.message || last.name : String(last)
}
