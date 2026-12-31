import { type ParseArgsOptionsConfig, parseArgs } from "node:util"

import type { Session } from "./auth.ts"
import { type ExitCode, PROGRAM, usage } from "./errors.ts"
import type { McpClient } from "./mcp.ts"

export interface Io {
  env: NodeJS.ProcessEnv
  out(text: string): void
  err(text: string): void
  openBrowser(url: string): void
}

export interface Context {
  session: Session
  mcp: McpClient
  io: Io
}

/** What a command prints: JSON, or lines of its own. */
export type Outcome = { json: unknown; exit?: ExitCode } | { text: string }

export interface Option {
  /** What the value is called in the help; an option without one is a switch. */
  value?: string
  help: string
}

export interface Command {
  name: string
  /** The arguments as the help shows them. */
  args?: string
  /** How few and how many arguments it takes; none by default. */
  arity?: readonly [min: number, max: number]
  summary: string
  options?: Record<string, Option>
  /** More lines for the command's own help. */
  notes?: string
  run(context: Context, input: Input): Promise<Outcome>
}

const COMMON_OPTIONS: Record<string, Option> = {
  "show-secrets": { help: "Print proxy passwords and IP reset links instead of ***" },
  help: { help: "Show this help" },
}

type Values = Record<string, string | boolean | undefined>

/** A command's parsed arguments and options. */
export class Input {
  readonly args: string[]
  readonly #name: string
  readonly #values: Values

  constructor(command: Command, argv: string[]) {
    const options: ParseArgsOptionsConfig = {}
    for (const [name, { value }] of Object.entries({ ...command.options, ...COMMON_OPTIONS })) {
      options[name] = { type: value ? "string" : "boolean" }
    }
    options["help"]!.short = "h"
    this.#name = command.name
    try {
      const parsed = parseArgs({ args: argv, options, allowPositionals: true })
      this.args = parsed.positionals
      this.#values = parsed.values as Values
    } catch (error) {
      throw usage((error as Error).message, `Run \`${PROGRAM} ${command.name} --help\`.`)
    }
    const [min, max] = command.arity ?? [0, 0]
    if (!this.flag("help") && (this.args.length < min || this.args.length > max)) {
      throw usage(`Usage: ${usageLine(command)}`)
    }
  }

  text(name: string): string | undefined {
    const value = this.#values[name]
    return typeof value === "string" ? value : undefined
  }

  flag(name: string): boolean {
    return this.#values[name] === true
  }

  integer(name: string): number | undefined {
    const value = this.text(name)
    return value === undefined ? undefined : integer(`--${name}`, value)
  }

  /** The command that asks for the same again with `more` options, for a shell. */
  commandLine(more: Values): string {
    const options = Object.entries({ ...this.#values, ...more }).map(([name, value]) =>
      typeof value === "string" ? `--${name}=${value}` : `--${name}`,
    )
    return [PROGRAM, ...[this.#name, ...this.args, ...options].map(shellWord)].join(" ")
  }
}

/** `word` as a POSIX shell reads it back unchanged. */
function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`
}

export function integer(name: string, value: string): number {
  if (!/^\d{1,9}$/.test(value)) throw usage(`${name} must be a whole number, got ${value}`)
  return Number(value)
}

function usageLine(command: Command): string {
  const options = command.options ? "[options]" : ""
  return [PROGRAM, command.name, command.args, options].filter(Boolean).join(" ")
}

export function commandHelp(command: Command): string {
  const options = Object.entries({ ...command.options, ...COMMON_OPTIONS }).map(
    ([name, { value, help }]) => row(`--${name}${value ? ` <${value}>` : ""}`, help, 28),
  )
  return [
    `${command.summary}\n`,
    `Usage: ${usageLine(command)}\n`,
    `Options:\n${options.join("\n")}\n`,
    ...(command.notes ? [`${command.notes}\n`] : []),
  ].join("\n")
}

export function row(left: string, right: string, width: number): string {
  return `  ${left.padEnd(width)}  ${right}`
}
