import { randomUUID } from "node:crypto"

import { type Command, type Context, type Input, integer, type Option } from "../command.ts"
import { CliError, EXIT, PROGRAM, usage } from "../errors.ts"
import { isRecord, record } from "../json.ts"
import { UNRECOGNISED } from "../tool-errors.ts"

const PAY_OPTIONS: Record<string, Option> = {
  key: { value: "key", help: "Names this payment: a retry with the same key within a day is not charged again" },
  confirm: { help: "Pay. Without it nothing is charged and the price is shown" },
}

const PAY_NOTES = `Run it without --confirm first: \`quote\` is the price, \`quote_note\` says what the price
leaves out or how it is worked out when there is no figure, and \`confirm_command\` is the exact command
that pays. Show both to the user and run that command only after they agree.
If it ends without an answer, run the same command again at once, with the same --key.`

const REPEAT_HINT =
  "It is not known whether the payment went through. Repeat the same command with the same --key now: a retry is not charged again. After a day, look at `transactions` (`transactions STAR` for Stars) first."

/** The payment's key, or its proxy, is taken by a payment running, held or made. */
const MAY_EXIST = new Set(["CONFLICT", "OPERATION_IN_PROGRESS", "OPERATION_HELD"])
const MAY_EXIST_HINT =
  "Do not start a new payment: this one may exist already. Look at `orders` and `transactions` (`transactions STAR` for Stars), or repeat the same command with the same --key in a minute."

type Args = Record<string, unknown>

/** Shows what a purchase costs, or makes it when the command line says --confirm. */
async function purchase(
  { mcp }: Context,
  input: Input,
  tool: string,
  args: Args,
  checkPreview: (preview: Args) => void = () => {},
): Promise<{ json: unknown }> {
  const given = input.text("key")
  if (input.flag("confirm")) {
    if (!given) {
      throw usage(
        "--confirm needs the --key of a preview",
        "Run the command without --confirm first and use the `confirm_command` it prints.",
      )
    }
    try {
      return { json: await mcp.call(tool, { ...args, idempotency_key: given, confirm: true }) }
    } catch (error) {
      throw paymentError(error)
    }
  }

  const key = given ?? randomUUID()
  const answer = record(await mcp.call(tool, { ...args, idempotency_key: key, confirm: false }))
  checkPreview(answer)
  // The server words these three for a model that calls the tool itself.
  const { dry_run: _d, action: _a, next_step: _n, ...preview } = answer
  return {
    json: {
      charged: false,
      ...preview,
      next_step:
        "Show the user the quote and the quote_note, whichever are here. After they agree, run confirm_command.",
      confirm_command: input.commandLine({ key, confirm: true }),
    },
  }
}

/**
 * The same failure with what to do about the money. Only a refusal this program
 * knows says that nothing was charged; whatever else happened, it may have been.
 */
function paymentError(error: unknown): unknown {
  if (!(error instanceof CliError)) return error
  const { exit, code, message, details } = error
  if (MAY_EXIST.has(code)) return new CliError(exit, code, message, { hint: MAY_EXIST_HINT, details })
  if (exit !== EXIT.unavailable && code !== UNRECOGNISED) return error
  return new CliError(EXIT.unavailable, code, message, { hint: REPEAT_HINT })
}

/** Refuses to go on from a preview that found nothing to sell. */
function requirePrice(offerId: number, { quote, matched_offer: offer }: Args): void {
  if (isRecord(quote)) return
  if (!isRecord(offer)) {
    throw new CliError(EXIT.refused, "no_price", `Offer ${offerId} is not on sale`, {
      hint: `Run \`${PROGRAM} offers\` to see what is.`,
    })
  }
  throw new CliError(EXIT.refused, "no_price", `Offer ${offerId} has no such option on sale`, {
    hint: "Give --option the `tarification_index` of one of the offer's `options`.",
    details: { offer },
  })
}

export const PURCHASE_COMMANDS: Command[] = [
  {
    name: "buy",
    args: "<offer_id>",
    arity: [1, 1],
    summary: "Buy proxies: shows the price first, pays with --confirm",
    options: {
      quantity: { value: "n", help: "How many proxies, 1 to 50 (1 by default)" },
      option: { value: "n", help: "`tarification_index` of one of the offer's `options`" },
      period: { value: "days", help: "Instead of --option: the days of one of the options" },
      "payment-method": {
        value: "method",
        help: "wallet (default), or a payment page: stripe, cryptocloud and others",
      },
      currency: { value: "code", help: "USD or STAR" },
      promo: { value: "code", help: "Promo code" },
      "auto-renew": { help: "Renew from the wallet when the period ends" },
      ...PAY_OPTIONS,
    },
    notes: PAY_NOTES,
    async run(context, input) {
      const offer_id = integer("offer_id", input.args[0]!)
      const args = {
        offer_id,
        quantity: input.integer("quantity") ?? 1,
        tarification_index: input.integer("option"),
        period_days: input.integer("period"),
        payment_method: input.text("payment-method")?.toLowerCase(),
        payment_currency: input.text("currency")?.toUpperCase(),
        promo_code: input.text("promo"),
        auto_renew: input.flag("auto-renew") || undefined,
      }
      return purchase(context, input, "create_proxy_order", args, (preview) =>
        requirePrice(offer_id, preview),
      )
    },
  },
  {
    name: "extend",
    args: "<order_id>",
    arity: [1, 1],
    summary: "Extend a proxy: shows the price first, pays with --confirm",
    options: {
      months: { value: "n", help: "Residential and datacenter proxies: months, 1 to 24" },
      option: { value: "n", help: "Mobile proxies: `tarification_index` of one of the offer's `options`" },
      currency: { value: "code", help: "USD, or STAR for a mobile proxy" },
      ...PAY_OPTIONS,
    },
    notes: PAY_NOTES,
    async run(context, input) {
      const months = input.integer("months")
      const option = input.integer("option")
      if ((months === undefined) === (option === undefined)) {
        throw usage("Give either --months (residential, datacenter) or --option (mobile)")
      }
      return purchase(context, input, "extend_proxy_period", {
        order_id: input.args[0],
        months,
        tarification_index: option,
        payment_currency: input.text("currency")?.toUpperCase(),
      })
    },
  },
  {
    name: "bandwidth",
    args: "<order_id> <gb>",
    arity: [2, 2],
    summary: "Add traffic to a residential or datacenter proxy; pays with --confirm",
    options: PAY_OPTIONS,
    notes: PAY_NOTES,
    async run(context, input) {
      return purchase(context, input, "buy_proxy_bandwidth", {
        order_id: input.args[0],
        bandwidth_gb: integer("gb", input.args[1]!),
      })
    },
  },
]
