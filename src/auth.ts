import { CliError, EXIT, signInNeeded, usage } from "./errors.ts"
import { isSecure } from "./http.ts"
import { type Approval, authorize, refresh, revoke } from "./oauth.ts"
import type { SignIn, Store } from "./store.ts"

/** An access token this close to its end is refreshed before use. */
const EXPIRY_MARGIN_MS = 60_000

export type Credentials = Record<string, string>

/** Who the CLI is to one MCP server: an API key, or the saved browser sign-in. */
export class Session {
  readonly server: string
  readonly #store: Store
  readonly #apiKey: string | undefined

  constructor(options: { server: string; store: Store; apiKey?: string | undefined }) {
    if (!isSecure(options.server)) {
      throw usage("PROXYJAM_MCP_URL must be an https address without a login in it")
    }
    this.server = options.server
    this.#store = options.store
    this.#apiKey = options.apiKey
  }

  get usesApiKey(): boolean {
    return this.#apiKey !== undefined
  }

  /** The saved sign-in, when it is for this server. */
  async saved(): Promise<SignIn | null> {
    const signIn = await this.#store.read()
    return signIn?.server === this.server ? signIn : null
  }

  /** The headers that identify the caller, refreshed when they are about to lapse. */
  async headers(): Promise<Credentials> {
    if (this.#apiKey !== undefined) return { "x-api-key": this.#apiKey }
    const signIn = await this.saved()
    if (!signIn) throw signInNeeded("Not signed in to ProxyJam")
    return bearer(lapses(signIn) ? await this.#refresh(lapses) : signIn)
  }

  /** Replaces credentials the server has just rejected, or says that it cannot. */
  async renew(rejected: Credentials): Promise<void> {
    if (this.#apiKey !== undefined) throw this.rejection()
    await this.#refresh(
      (current) => bearer(current)["authorization"] === rejected["authorization"],
    )
  }

  /** What to say when ProxyJam does not take these credentials. */
  rejection(): CliError {
    if (this.#apiKey === undefined) return signInNeeded("ProxyJam does not accept this sign-in")
    return new CliError(
      EXIT.signIn,
      "api_key_rejected",
      "ProxyJam does not accept the API key in PROXYJAM_API_KEY",
      { hint: "Create a key in the dashboard under API keys, or unset the variable and sign in." },
    )
  }

  /** Signs in through the browser, in place of the sign-in there was. */
  async signIn(approval: Approval): Promise<SignIn> {
    // Find out that the sign-in cannot be saved before the person approves it.
    await this.#store.withLock(async () => {})
    const signIn = { ...(await authorize(this.server, approval)), server: this.server }
    const previous = await this.#store.withLock(async () => {
      const old = await this.#store.read()
      await this.#store.write(signIn)
      return old
    })
    // Best effort: a connection left behind lapses by itself in 30 days.
    if (previous) await revoke(previous).catch(() => {})
    return signIn
  }

  /** Ends the connection here and on the server; false when there was none. */
  async signOut(): Promise<boolean> {
    const signIn = await this.#store.withLock(async () => {
      const current = await this.#store.read()
      await this.#store.clear()
      return current
    })
    if (!signIn) return false
    try {
      await revoke(signIn)
    } catch {
      throw new CliError(
        EXIT.unavailable,
        "not_revoked",
        "Signed out on this computer, but ProxyJam could not be told to end the connection",
        { hint: "End it in the dashboard: Settings, Connected apps." },
      )
    }
    return true
  }

  /**
   * One refresh at a time on this computer, and only while `stale` still holds:
   * a refresh token used twice revokes the whole connection, and agents run
   * commands side by side.
   */
  async #refresh(stale: (current: SignIn) => boolean): Promise<SignIn> {
    return this.#store.withLock(async () => {
      const current = await this.saved()
      if (!current) throw signInNeeded("Not signed in to ProxyJam")
      if (!stale(current)) return current

      const renewed = await refresh(current, this.server)
      if (!renewed) {
        await this.#store.clear()
        throw signInNeeded("The ProxyJam sign-in was revoked or has expired")
      }
      await this.#store.write(renewed)
      return renewed
    })
  }
}

function lapses({ expires_at }: SignIn): boolean {
  return expires_at - Date.now() < EXPIRY_MARGIN_MS
}

function bearer(signIn: SignIn): Credentials {
  return { authorization: `Bearer ${signIn.access_token}` }
}
