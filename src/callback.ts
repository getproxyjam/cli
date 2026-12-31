import { randomBytes } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import { CliError, EXIT, signInFailed } from "./errors.ts"

export interface Callback {
  redirectUri: string
  state: string
  /** The authorization code, once the person has approved in the browser. */
  code(timeoutMs: number): Promise<string>
  close(): void
}

/** Listens on this computer, on a port of its own, for the browser to come back. */
export async function listenForCallback(issuer: string): Promise<Callback> {
  const state = randomBytes(16).toString("base64url")
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  // `code()` may not be waiting yet when the answer is a refusal.
  promise.catch(() => {})

  const server = createServer((req, res) => {
    // Not `new URL`: it throws on some of what a local program may send here.
    const [path, ...query] = (req.url ?? "").split("?")
    const answer = new URLSearchParams(query.join("?"))
    const say = (status: number, text: string): void => {
      res
        .writeHead(status, { "content-type": "text/plain; charset=utf-8", connection: "close" })
        .end(text)
    }
    if (path !== "/callback") return say(404, "Not found")
    // Not the page this command opened: ignore it and keep waiting.
    if (answer.get("state") !== state) return say(400, "This sign-in was not started here.")

    const code = answer.get("code")
    if (answer.get("iss") !== issuer) {
      say(400, "The answer did not come from ProxyJam. Go back to the terminal.")
      reject(signInFailed("the answer came from another server"))
    } else if (answer.get("error") === "access_denied") {
      say(200, "Access was not given. You can close this tab.")
      reject(new CliError(EXIT.signIn, "access_denied", "The sign-in was declined in the browser"))
    } else if (answer.has("error") || !code) {
      say(400, "Sign-in failed. Go back to the terminal.")
      reject(signInFailed(answer.get("error") ?? "the browser brought no code"))
    } else {
      say(200, "Permission given. You can close this tab and go back to the terminal.")
      resolve(code)
    }
  })
  await new Promise<void>((done, failed) => {
    server.once("error", failed)
    server.listen(0, "127.0.0.1", done)
  })

  return {
    redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`,
    state,
    async code(timeoutMs) {
      const timer = setTimeout(() => {
        reject(
          new CliError(EXIT.signIn, "sign_in_timeout", "Nobody approved the sign-in in time"),
        )
      }, timeoutMs)
      try {
        return await promise
      } finally {
        clearTimeout(timer)
      }
    },
    close() {
      server.close()
      // A browser may hold a spare connection open, and the process with it.
      setTimeout(() => server.closeAllConnections(), 1_000).unref()
    },
  }
}
