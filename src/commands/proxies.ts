import type { Command, Context } from "../command.ts"
import { CliError, EXIT, unavailable, usage } from "../errors.ts"
import { createPrivate, errno, replacePrivate } from "../files.ts"
import { record } from "../json.ts"
import { checkProxy, type Endpoint, endpointOf, formatEndpoint } from "../proxies.ts"

const TRACE_URL = "https://proxyjam.com/cdn-cgi/trace"
const CHECK_TIMEOUT_MS = 20_000
const PAGE_SIZE = 100

const DEAD_HINT =
  "Look at the order: its proxy_status and expiry, and, if whitelisted_ips is not empty, whether this computer's address is in it. A network that blocks the proxy's port gives the same result."

/** The proxies of every order with this status, page after page. */
async function endpoints(
  { mcp }: Context,
  status: string,
): Promise<{ found: Endpoint[]; skipped: number }> {
  const found: Endpoint[] = []
  let skipped = 0
  let cursor: unknown
  do {
    const args = { status, limit: PAGE_SIZE, cursor, response_format: "json" }
    const { rows, pagination } = record(await mcp.call("list_my_orders", args))
    if (!Array.isArray(rows)) throw unavailable("ProxyJam sent an unexpected answer")
    for (const row of rows) {
      const endpoint = endpointOf(record(row))
      if (endpoint) found.push(endpoint)
      else skipped += 1
    }
    cursor = record(pagination)["next_cursor"] ?? undefined
  } while (cursor !== undefined)
  return { found, skipped }
}

/** Writes `text` for the owner's eyes only; an existing file needs `force`. */
async function writePrivate(path: string, text: string, force: boolean): Promise<void> {
  try {
    await (force ? replacePrivate(path, text) : createPrivate(path, text))
  } catch (error) {
    if (errno(error) !== "EEXIST") {
      throw new CliError(EXIT.usage, "cannot_write", (error as Error).message)
    }
    throw new CliError(EXIT.usage, "file_exists", `${path} already exists`, {
      hint: "Choose another file, or add --force to replace it.",
    })
  }
}

export const PROXY_COMMANDS: Command[] = [
  {
    name: "check",
    args: "<order_id>",
    arity: [1, 1],
    summary: "Test a proxy from this computer: its IP address, country and speed",
    notes: `One small request goes through the proxy. \`country\` is where Cloudflare places the
address; other databases may differ. Exit code 1 means the proxy did not work.`,
    async run({ mcp }, { args }) {
      const order_id = args[0]!
      const order = record(await mcp.call("get_order", { order_id }))
      const endpoint = endpointOf(order)
      if (!endpoint) {
        throw new CliError(
          EXIT.refused,
          "no_proxy_yet",
          `Order ${order_id} has no proxy to check; its status is ${String(order["status"])}`,
        )
      }
      const result = await checkProxy(endpoint, { url: TRACE_URL, timeoutMs: CHECK_TIMEOUT_MS })
      const { protocol, host, port } = endpoint
      const { ok, ...rest } = result
      return {
        json: { ok, order_id, protocol, host, port, ...rest, ...(!ok && { hint: DEAD_HINT }) },
        exit: ok ? EXIT.ok : EXIT.refused,
      }
    },
  },
  {
    name: "export",
    summary: "All your proxies as lines, with their passwords",
    options: {
      out: { value: "file", help: "Write them to this file, readable by you alone (on Windows, as its folder allows)" },
      force: { help: "Replace the file if it exists" },
      format: { value: "format", help: "plain (host:port:user:pass, the default) or url" },
      status: { value: "status", help: "Orders with this status (provisioned by default)" },
    },
    notes: `The lines always hold the real passwords. Use --out so that they go to the file and not to
your output. Orders with this status that have no proxy are skipped and counted.`,
    async run(context, input) {
      const format = input.text("format") ?? "plain"
      if (format !== "plain" && format !== "url") {
        throw usage(`--format must be plain or url, got ${format}`)
      }
      const { found, skipped } = await endpoints(context, input.text("status") ?? "provisioned")
      if (!found.length) {
        throw new CliError(EXIT.refused, "nothing_to_export", "No order here has a proxy")
      }
      const text = found.map((endpoint) => `${formatEndpoint(endpoint, format)}\n`).join("")
      const path = input.text("out")
      if (path === undefined) return { text }
      await writePrivate(path, text, input.flag("force"))
      return { json: { written: found.length, skipped, path } }
    },
  },
]
