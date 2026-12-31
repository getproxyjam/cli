import { mkdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"

import { CliError, EXIT } from "./errors.ts"
import { errno, replacePrivate } from "./files.ts"
import { isRecord } from "./json.ts"
import type { Grant } from "./oauth.ts"

export interface SignIn extends Grant {
  /** The MCP server this grant is for. */
  server: string
}

const LOCK_POLL_MS = 50
const SQLITE_BUSY = 5

/** The saved sign-in: one file, readable by its owner alone. */
export class Store {
  readonly #dir: string
  readonly #file: string
  readonly #lock: string

  constructor(dir: string) {
    this.#dir = dir
    this.#file = join(dir, "credentials.json")
    this.#lock = join(dir, "credentials.lock")
  }

  /** `null` when there is no usable sign-in, a damaged file included. */
  async read(): Promise<SignIn | null> {
    try {
      const value: unknown = JSON.parse(await readFile(this.#file, "utf8"))
      return isSignIn(value) ? value : null
    } catch (error) {
      if (error instanceof SyntaxError || errno(error) === "ENOENT") return null
      throw error
    }
  }

  async write(signIn: SignIn): Promise<void> {
    await this.#ensureDir()
    await replacePrivate(this.#file, JSON.stringify(signIn))
  }

  async clear(): Promise<void> {
    await rm(this.#file, { force: true })
  }

  /**
   * Runs `work` while no other command on this computer runs its own. The lock
   * is SQLite's on an empty file, because the system frees it with the process:
   * a lock file told dead by its age is also taken from a laptop that slept.
   */
  async withLock<T>(work: () => Promise<T>): Promise<T> {
    const lock = await this.#openLock()
    try {
      while (!tryLock(lock)) await sleep(LOCK_POLL_MS)
      return await work()
    } finally {
      lock.close()
    }
  }

  async #openLock(): Promise<DatabaseSync> {
    // Loaded here: Node warns about this module, and `main` mutes that first.
    const { DatabaseSync } = await import("node:sqlite")
    try {
      await this.#ensureDir()
      return new DatabaseSync(this.#lock)
    } catch {
      throw new CliError(EXIT.usage, "cannot_write", `Cannot keep a sign-in in ${this.#dir}`, {
        hint: "Set PROXYJAM_CONFIG_DIR to a folder you can write to, or use PROXYJAM_API_KEY, which needs none.",
      })
    }
  }

  async #ensureDir(): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 })
  }
}

function tryLock(lock: DatabaseSync): boolean {
  try {
    lock.exec("BEGIN EXCLUSIVE")
    return true
  } catch (error) {
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return false
    throw error
  }
}

export function configDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string,
): string {
  if (env["PROXYJAM_CONFIG_DIR"]) return env["PROXYJAM_CONFIG_DIR"]
  const base =
    (platform === "win32" ? env["APPDATA"] : env["XDG_CONFIG_HOME"]) || join(home, ".config")
  return join(base, "proxyjam")
}

function isSignIn(value: unknown): value is SignIn {
  return (
    isRecord(value) &&
    ["server", "client_id", "token_endpoint", "access_token", "refresh_token"].every(
      (key) => typeof value[key] === "string",
    ) &&
    typeof value["expires_at"] === "number" &&
    Array.isArray(value["scopes"])
  )
}
