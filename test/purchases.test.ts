import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { test } from "node:test"

import { API_KEY, FakeServer, ProtocolFailure, ToolFailure } from "./fake-server.ts"
import { cli } from "./helpers.ts"
import { errors } from "./snapshot.ts"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The words a shell would hand to the program for `command`. */
function shellWords(command: string): string[] {
  const script = `proxyjam() { for word; do printf '%s\\0' "$word"; done; }; ${command}`
  return execFileSync("/bin/sh", ["-c", script], { encoding: "utf8" }).split("\0").slice(0, -1)
}

const PRICED = () => ({ quote: { currency: "USD", amount: "4.20" } })

const PAID: [line: string, tool: string, args: Record<string, unknown>][] = [
  [
    "buy 42 --quantity 2 --option 1 --period 30 --payment-method stripe --currency usd --auto-renew",
    "create_proxy_order",
    {
      offer_id: 42,
      quantity: 2,
      tarification_index: 1,
      period_days: 30,
      payment_method: "stripe",
      payment_currency: "USD",
      auto_renew: true,
    },
  ],
  ["buy 42", "create_proxy_order", { offer_id: 42, quantity: 1 }],
  ["extend 0b6a7c1e --months 3", "extend_proxy_period", { order_id: "0b6a7c1e", months: 3 }],
  [
    "extend 0b6a7c1e --option 0 --currency star",
    "extend_proxy_period",
    { order_id: "0b6a7c1e", tarification_index: 0, payment_currency: "STAR" },
  ],
  ["bandwidth 0b6a7c1e 5", "buy_proxy_bandwidth", { order_id: "0b6a7c1e", bandwidth_gb: 5 }],
]

for (const [line, tool, args] of PAID) {
  test(`${line}: a preview, then its own command pays once with the same key`, async (t) => {
    const fake = await FakeServer.start(t)
    fake.tools[tool] = ({ confirm }) =>
      confirm
        ? { orders: [{ id: "o1", proxy_password: "p" }] }
        : { dry_run: true, action: tool, quote: { amount: "4.20" }, next_step: "confirm=True" }

    const preview = await cli(fake, line.split(" "))
    assert.equal(preview.exit, 0, JSON.stringify(preview.error))
    const { idempotency_key: key, ...sent } = fake.calls[0]!.args
    assert.match(String(key), UUID)
    assert.deepEqual(sent, { ...args, confirm: false })
    assert.equal(preview.json.charged, false)
    assert.deepEqual(preview.json.quote, { amount: "4.20" })
    assert.equal(preview.json.dry_run, undefined)
    assert.doesNotMatch(preview.json.next_step, /confirm=True/)

    const words = shellWords(preview.json.confirm_command)
    const paid = await cli(fake, words)
    assert.equal(paid.exit, 0, JSON.stringify(paid.error))
    assert.deepEqual(fake.calls[1]!.args, { ...args, idempotency_key: key, confirm: true })
    assert.deepEqual(paid.json, { orders: [{ id: "o1", proxy_password: "***" }] })
  })

  test(`${line}: --confirm without --key sends nothing`, async (t) => {
    const fake = await FakeServer.start(t)
    const ran = await cli(fake, [...line.split(" "), "--confirm"])
    assert.deepEqual([ran.exit, ran.error.code], [2, "bad_arguments"])
    assert.match(ran.error.message, /--key/)
    assert.deepEqual(fake.requests, [])
  })
}

test("a promo code reaches the shell and comes back unchanged", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["create_proxy_order"] = PRICED
  for (const promo of ["NEW YEAR", "it's", "$(id)", "a;b", "-x"]) {
    const preview = await cli(fake, ["buy", "42", `--promo=${promo}`])
    const paid = await cli(fake, shellWords(preview.json.confirm_command))
    assert.equal(paid.exit, 0, JSON.stringify(paid.error))
    assert.equal(fake.calls.at(-1)!.args["promo_code"], promo)
  }
})

test("a preview keeps a key it is given", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["create_proxy_order"] = PRICED
  const { json } = await cli(fake, ["buy", "42", "--key", "my-own-key-1"])
  assert.match(json.confirm_command, /--key=my-own-key-1 --confirm$/)
})

test("a purchase without a price is refused, not offered for payment", async (t) => {
  const fake = await FakeServer.start(t)
  const offer = { id: 42, options: [{ period_days: 30, price: "4.20" }] }
  fake.tools["create_proxy_order"] = () => ({ quote: null, quote_note: "n", matched_offer: offer })
  const wrong = await cli(fake, ["buy", "42", "--option", "7"])
  assert.deepEqual([wrong.exit, wrong.out, wrong.error.code], [1, "", "no_price"])
  assert.deepEqual(wrong.error.details, { offer })
  assert.match(wrong.error.hint, /--option/)

  fake.tools["create_proxy_order"] = () => ({ quote: null, quote_note: "n", matched_offer: null })
  const gone = await cli(fake, ["buy", "42"])
  assert.deepEqual([gone.exit, gone.error.code], [1, "no_price"])
  assert.match(gone.error.message, /42 is not on sale/)
})

test("a line that ends its options with -- still gets a command that pays", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["create_proxy_order"] = ({ confirm }) => (confirm ? {} : { quote: { amount: "4.20" } })
  const preview = await cli(fake, ["buy", "--quantity", "2", "--", "42"])
  const paid = await cli(fake, shellWords(preview.json.confirm_command))
  assert.equal(paid.exit, 0, JSON.stringify(paid.error))
  assert.deepEqual(fake.calls[1]!.args, { ...fake.calls[0]!.args, confirm: true })
})

test("a payment the server cannot price says so and still can be made", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["buy_proxy_bandwidth"] = () => ({ quote: null, quote_note: "The order's own price." })
  const { exit, json } = await cli(fake, ["bandwidth", "0b6a7c1e", "5"])
  assert.equal(exit, 0)
  assert.equal(json.quote_note, "The order's own price.")
  assert.match(json.next_step, /quote_note/)
  assert.match(json.confirm_command, /--confirm$/)
})

const PAY_LINE = "extend 0b6a7c1e --months 1 --key key-12345 --confirm".split(" ")
const REPEAT = /same --key/
const MAY_EXIST = /Do not start a new payment/

/** What a failed payment is followed by; every other failure charged nothing. */
const ADVICE: Record<string, RegExp> = {
  api_conflict: MAY_EXIST,
  api_in_progress: MAY_EXIST,
  api_held: MAY_EXIST,
  api_down: REPEAT,
  api_timeout: REPEAT,
  api_disconnected: REPEAT,
  api_garbled: REPEAT,
  sign_in_unavailable: REPEAT,
}

test("a failed payment never invites a second one", async (t) => {
  const fake = await FakeServer.start(t)
  for (const [name, text] of Object.entries(errors)) {
    fake.calls.length = 0
    fake.tools["extend_proxy_period"] = () => {
      throw new ToolFailure(text)
    }
    const { exit, error } = await cli(fake, PAY_LINE)
    const advice = ADVICE[name]
    if (advice) assert.match(error.hint ?? "", advice, name)
    else assert.doesNotMatch(error.hint ?? "", /payment/, name)
    if (advice === REPEAT) assert.equal(exit, 5, name)
    assert.equal(fake.calls.length, 1, `${name}: sent again`)
  }
})

test("a payment that fails in words nobody knows may have gone through", async (t) => {
  const fake = await FakeServer.start(t)
  for (const answer of [
    new ToolFailure("Something new went wrong"),
    new ProtocolFailure("Request cancelled"),
    "<html>",
  ]) {
    fake.tools["extend_proxy_period"] = () => {
      if (typeof answer === "string") return answer
      throw answer
    }
    const { exit, error } = await cli(fake, PAY_LINE)
    assert.equal(exit, 5)
    assert.match(error.hint, REPEAT)
  }
})

test("a preview that fails gives no advice about a payment", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["extend_proxy_period"] = () => {
    throw new ToolFailure(errors["api_in_progress"])
  }
  const { exit, error } = await cli(fake, ["extend", "0b6a7c1e", "--months", "1"])
  assert.deepEqual([exit, error.hint], [1, undefined])
})

test("an extension names its length once", async (t) => {
  const fake = await FakeServer.start(t)
  for (const line of ["extend 0b6a7c1e", "extend 0b6a7c1e --months 1 --option 0"]) {
    assert.equal((await cli(fake, line.split(" "))).exit, 2)
  }
  assert.deepEqual(fake.requests, [])
})

test("settings call their tool", async (t) => {
  const fake = await FakeServer.start(t)
  const order_id = "0b6a7c1e"
  const cases: [string, string, Record<string, unknown>][] = [
    ["auto-renew 0b6a7c1e on", "set_auto_renew", { order_id, enabled: true }],
    ["auto-renew 0b6a7c1e off", "set_auto_renew", { order_id, enabled: false }],
    [
      "allow-ips 0b6a7c1e 1.1.1.1 2.2.2.2",
      "set_proxy_whitelist",
      { order_id, whitelisted_ips: ["1.1.1.1", "2.2.2.2"] },
    ],
    ["allow-ips 0b6a7c1e --clear", "set_proxy_whitelist", { order_id, whitelisted_ips: [] }],
    ["protocol 0b6a7c1e socks5", "change_proxy_protocol", { order_id, new_type: "SOCKS5" }],
    ["protocol 0b6a7c1e HTTP", "change_proxy_protocol", { order_id, new_type: "HTTP" }],
    ["sync 0b6a7c1e", "sync_proxy_state", { order_id }],
    ["reset-ip 0b6a7c1e", "reset_mobile_proxy_ip", { order_id }],
  ]
  for (const [line, tool, args] of cases) {
    const ran = await cli(fake, line.split(" "))
    assert.equal(ran.exit, 0, JSON.stringify(ran.error))
    assert.deepEqual(fake.calls.at(-1), { tool, args, credential: API_KEY }, line)
  }
})

test("a setting that is unclear changes nothing", async (t) => {
  const fake = await FakeServer.start(t)
  for (const line of [
    "auto-renew 0b6a7c1e maybe",
    "auto-renew 0b6a7c1e",
    "allow-ips 0b6a7c1e",
    "allow-ips 0b6a7c1e 1.1.1.1 --clear",
    "protocol 0b6a7c1e ftp",
  ]) {
    assert.equal((await cli(fake, line.split(" "))).exit, 2, line)
  }
  assert.deepEqual(fake.requests, [])
})
