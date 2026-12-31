import type { Command } from "../command.ts"
import { usage } from "../errors.ts"

/** The value meant by `text`, or a refusal that lists what it may be. */
function oneOf<T>(name: string, choices: Record<string, T>, text: string): T {
  const choice = Object.entries(choices).find(([key]) => key === text.toLowerCase())
  if (!choice) throw usage(`${name} must be ${Object.keys(choices).join(" or ")}, got ${text}`)
  return choice[1]
}

/** Changes to a running proxy. They cost nothing. */
export const SETTINGS_COMMANDS: Command[] = [
  {
    name: "auto-renew",
    args: "<order_id> on|off",
    arity: [2, 2],
    summary: "Turn renewal from the wallet on or off",
    async run({ mcp }, { args }) {
      const enabled = oneOf("The second argument", { on: true, off: false }, args[1]!)
      return { json: await mcp.call("set_auto_renew", { order_id: args[0], enabled }) }
    },
  },
  {
    name: "allow-ips",
    args: "<order_id> [ip...]",
    arity: [1, 257],
    summary: "Replace the IP addresses allowed to use a proxy",
    options: { clear: { help: "Remove every address from the list" } },
    async run({ mcp }, input) {
      const [order_id, ...whitelisted_ips] = input.args
      if (input.flag("clear") === whitelisted_ips.length > 0) {
        throw usage("Give the full new list of IP addresses, or --clear to empty it")
      }
      return { json: await mcp.call("set_proxy_whitelist", { order_id, whitelisted_ips }) }
    },
  },
  {
    name: "protocol",
    args: "<order_id> http|socks5",
    arity: [2, 2],
    summary: "Switch a proxy between HTTP and SOCKS5",
    async run({ mcp }, { args }) {
      const new_type = oneOf("The protocol", { http: "HTTP", socks5: "SOCKS5" }, args[1]!)
      return { json: await mcp.call("change_proxy_protocol", { order_id: args[0], new_type }) }
    },
  },
  {
    name: "sync",
    args: "<order_id>",
    arity: [1, 1],
    summary: "Reread a residential or datacenter proxy: its address, password and expiry",
    async run({ mcp }, { args }) {
      return { json: await mcp.call("sync_proxy_state", { order_id: args[0] }) }
    },
  },
  {
    name: "reset-ip",
    args: "<order_id>",
    arity: [1, 1],
    summary: "Give a mobile proxy a new IP address now",
    async run({ mcp }, { args }) {
      return { json: await mcp.call("reset_mobile_proxy_ip", { order_id: args[0] }) }
    },
  },
]
