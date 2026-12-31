import type { Command, Input } from "../command.ts"

const LIST_OPTIONS = {
  limit: { value: "n", help: "Rows per page" },
  cursor: { value: "cursor", help: "pagination.next_cursor of the previous page" },
}

function page(input: Input): Record<string, unknown> {
  return {
    limit: input.integer("limit"),
    cursor: input.text("cursor"),
    response_format: "json",
  }
}

export const READ_COMMANDS: Command[] = [
  {
    name: "offers",
    summary: "Proxies on sale, with prices",
    options: {
      kind: { value: "kind", help: "residential, datacenter or mobile" },
      country: { value: "code", help: "Two-letter country code, such as US" },
      region: { value: "name", help: "Region, where the offer has one" },
      city: { value: "name", help: "City, where the offer has one" },
    },
    notes: [
      "An offer's `options` are its periods and prices; `buy --option` takes the",
      "`tarification_index` of one. An offer without options cannot be bought now. Narrow the",
      "list by kind and country: the whole catalogue is long.",
    ].join("\n"),
    async run({ mcp }, input) {
      const json = await mcp.call("list_offers", {
        kind: input.text("kind")?.toLowerCase(),
        country: input.text("country")?.toUpperCase(),
        region: input.text("region"),
        city: input.text("city"),
        response_format: "json",
      })
      return { json }
    },
  },
  {
    name: "orders",
    summary: "Your orders; one order is one proxy",
    options: {
      status: {
        value: "status",
        help: "new, waiting_payment, paid, provisioned, provisioning_failed, cancelled, refunded or expired",
      },
      ...LIST_OPTIONS,
    },
    notes: "`paid` means that the proxy is being set up, `provisioned` that it is ready.",
    async run({ mcp }, input) {
      const status = input.text("status")
      return { json: await mcp.call("list_my_orders", { status, ...page(input) }) }
    },
  },
  {
    name: "order",
    args: "<order_id>",
    arity: [1, 1],
    summary: "One order and its proxy",
    async run({ mcp }, { args }) {
      return { json: await mcp.call("get_order", { order_id: args[0] }) }
    },
  },
  {
    name: "traffic",
    args: "[order_id]",
    arity: [0, 1],
    summary: "Traffic used in the last 7 days, by all proxies or by one",
    async run({ mcp }, { args }) {
      const json = args.length
        ? await mcp.call("get_order_traffic", { order_id: args[0] })
        : await mcp.call("get_my_traffic_summary", { response_format: "json" })
      return { json }
    },
  },
  {
    name: "balance",
    args: "[currency]",
    arity: [0, 1],
    summary: "Wallet balances, or the one in USD or STAR",
    async run({ mcp }, { args }) {
      const json = args.length
        ? await mcp.call("get_wallet_balance", { currency: args[0]!.toUpperCase() })
        : await mcp.call("list_my_wallets", { response_format: "json" })
      return { json }
    },
  },
  {
    name: "transactions",
    args: "[currency]",
    arity: [0, 1],
    summary: "Wallet transactions, in USD unless you name STAR",
    options: LIST_OPTIONS,
    async run({ mcp }, input) {
      const currency = (input.args[0] ?? "USD").toUpperCase()
      return { json: await mcp.call("list_wallet_transactions", { currency, ...page(input) }) }
    },
  },
  {
    name: "transaction",
    args: "<transaction_id>",
    arity: [1, 1],
    summary: "One wallet transaction",
    async run({ mcp }, { args }) {
      return { json: await mcp.call("get_transaction", { transaction_id: args[0] }) }
    },
  },
]
