/** What the process exits with: a script reads the reason off the number. */
export const EXIT = {
  ok: 0,
  /** The server refused, or the proxy does not work. */
  refused: 1,
  usage: 2,
  signIn: 3,
  permission: 4,
  /** No usable answer: a network failure, a timeout, a server error. */
  unavailable: 5,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

/** How this process was started, so that a suggested command can be run as is. */
export const PROGRAM =
  process.env["npm_command"] === "exec" ? "npx -y proxyjam" : "proxyjam"

export class CliError extends Error {
  readonly exit: ExitCode
  readonly code: string
  readonly hint: string | undefined
  readonly details: unknown

  constructor(
    exit: ExitCode,
    code: string,
    message: string,
    extra: { hint?: string | undefined; details?: unknown } = {},
  ) {
    super(message)
    this.exit = exit
    this.code = code
    this.hint = extra.hint
    this.details = extra.details
  }
}

export function usage(message: string, hint?: string): CliError {
  return new CliError(EXIT.usage, "bad_arguments", message, { hint })
}

export function signInNeeded(message: string): CliError {
  return new CliError(EXIT.signIn, "sign_in_needed", message, {
    hint: `Run \`${PROGRAM} login\`, or set PROXYJAM_API_KEY where there is no browser.`,
  })
}

export function signInFailed(why: string): CliError {
  return new CliError(EXIT.refused, "sign_in_failed", `Sign-in failed: ${why}`)
}

/** No usable answer: what was asked may or may not have been done. */
export function unavailable(message: string, hint?: string): CliError {
  return new CliError(EXIT.unavailable, "unavailable", message, { hint })
}
