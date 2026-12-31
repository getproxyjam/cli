import { homedir } from "node:os"

import { Session } from "./auth.ts"
import { commandHelp, type Io, Input, row } from "./command.ts"
import { COMMANDS } from "./commands/index.ts"
import { CliError, EXIT, type ExitCode, PROGRAM, usage } from "./errors.ts"
import { McpClient } from "./mcp.ts"
import { errorJson, redact, render } from "./output.ts"
import { configDir, Store } from "./store.ts"
import { VERSION } from "./version.ts"

const SERVER = "https://proxyjam.com/mcp"

/** Runs one command line and says what the process should exit with. */
export async function run(argv: string[], io: Io): Promise<ExitCode> {
  try {
    return await dispatch(argv, io)
  } catch (error) {
    const failure =
      error instanceof CliError
        ? error
        : new CliError(EXIT.refused, "internal", error instanceof Error ? error.message : String(error))
    io.err(`${errorJson(failure)}\n`)
    return failure.exit
  }
}

async function dispatch([name, ...rest]: string[], io: Io): Promise<ExitCode> {
  if (name === undefined || ["help", "--help", "-h"].includes(name)) {
    io.out(overview())
    return EXIT.ok
  }
  if (name === "--version" || name === "version") {
    io.out(`${VERSION}\n`)
    return EXIT.ok
  }
  const command = COMMANDS.find((candidate) => candidate.name === name)
  if (!command) throw usage(`Unknown command: ${name}`, `Run \`${PROGRAM} --help\`.`)
  const input = new Input(command, rest)
  if (input.flag("help")) {
    io.out(commandHelp(command))
    return EXIT.ok
  }

  const session = new Session({
    server: io.env["PROXYJAM_MCP_URL"] || SERVER,
    store: new Store(configDir(io.env, process.platform, homedir())),
    apiKey: io.env["PROXYJAM_API_KEY"] || undefined,
  })
  const mcp = new McpClient(session)
  try {
    const outcome = await command.run({ session, mcp, io }, input)
    if ("text" in outcome) {
      io.out(outcome.text)
      return EXIT.ok
    }
    io.out(`${render(input.flag("show-secrets") ? outcome.json : redact(outcome.json))}\n`)
    return outcome.exit ?? EXIT.ok
  } finally {
    await mcp.close()
  }
}

function overview(): string {
  const commands = COMMANDS.map(({ name, args, summary }) =>
    row([name, args].filter(Boolean).join(" "), summary, 34),
  )
  return `ProxyJam: find, buy and manage proxies from the terminal.

Usage: ${PROGRAM} <command> [options]

Commands:
${commands.join("\n")}

${PROGRAM} <command> --help shows the options of one command.

Output: JSON on stdout, one row per line. An error is {"error": {"code", "message", "hint"}}
on stderr. In JSON, proxy passwords and IP reset links are *** without --show-secrets.

Exit codes: 0 done; 1 refused, or the proxy does not work; 2 wrong arguments;
3 sign-in needed; 4 permission missing; 5 no answer from ProxyJam.

Signing in: \`${PROGRAM} login\` opens the browser, where a person picks the permissions.
Without a browser set PROXYJAM_API_KEY to a key from the dashboard; such a key can always
spend the wallet.
`
}
