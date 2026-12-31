import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"

import { run } from "../src/cli.ts"
import { COMMANDS } from "../src/commands/index.ts"
import { VERSION } from "../src/version.ts"
import { API_KEY, FakeServer } from "./fake-server.ts"
import { cli } from "./helpers.ts"

const MAIN = new URL("../src/main.ts", import.meta.url).pathname

test("reads call the tool with the options given, and ask for JSON", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["list_offers"] = () => '[{"id":1},{"id":2}]'
  const cases: [string, string, Record<string, unknown>][] = [
    [
      "offers --kind mobile --country US --region CA --city LA",
      "list_offers",
      { kind: "mobile", country: "US", region: "CA", city: "LA", response_format: "json" },
    ],
    [
      "orders --status paid --limit 5 --cursor c1",
      "list_my_orders",
      { status: "paid", limit: 5, cursor: "c1", response_format: "json" },
    ],
    ["order 0b6a7c1e-aaaa", "get_order", { order_id: "0b6a7c1e-aaaa" }],
    ["traffic", "get_my_traffic_summary", { response_format: "json" }],
    ["traffic 0b6a7c1e-aaaa", "get_order_traffic", { order_id: "0b6a7c1e-aaaa" }],
    ["balance", "list_my_wallets", { response_format: "json" }],
    ["balance usd", "get_wallet_balance", { currency: "USD" }],
    ["transactions", "list_wallet_transactions", { currency: "USD", response_format: "json" }],
    [
      "transactions star --limit 2 --cursor c1",
      "list_wallet_transactions",
      { currency: "STAR", limit: 2, cursor: "c1", response_format: "json" },
    ],
    ["transaction 0b6a7c1e-aaaa", "get_transaction", { transaction_id: "0b6a7c1e-aaaa" }],
  ]
  for (const [line, tool, args] of cases) {
    const ran = await cli(fake, line.split(" "))
    assert.equal(ran.exit, 0, JSON.stringify(ran.error))
    assert.deepEqual(fake.calls.at(-1), { tool, args, credential: API_KEY }, line)
  }
  assert.deepEqual((await cli(fake, ["offers"])).json, [{ id: 1 }, { id: 2 }])
  assert.equal(fake.sessions.size, 0, "a command left its session open")
})

test("passwords are hidden until they are asked for", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["get_order"] = () => ({ id: "o1", proxy_password: "hunter2" })

  assert.equal((await cli(fake, ["order", "0b6a7c1e"])).json.proxy_password, "***")
  assert.equal(
    (await cli(fake, ["order", "0b6a7c1e", "--show-secrets"])).json.proxy_password,
    "hunter2",
  )
})

test("a wrong command line is refused before any request", async (t) => {
  const fake = await FakeServer.start(t)
  for (const line of [
    "ofers",
    "offers --colour red",
    "orders --limit abc",
    "orders --limit 1.5",
    "orders --limit",
    "orders extra",
    "order",
    "order a b",
    "buy",
    "buy abc",
  ]) {
    const ran = await cli(fake, line.split(" "))
    assert.deepEqual([ran.exit, ran.error?.code, ran.out], [2, "bad_arguments", ""], line)
  }
  assert.deepEqual(fake.requests, [])
})

test("help lists every command, and each command has its own", async (t) => {
  const fake = await FakeServer.start(t)
  for (const argv of [[], ["--help"], ["help"], ["-h"]]) {
    const { exit, out } = await cli(fake, argv)
    assert.equal(exit, 0)
    for (const { name } of COMMANDS) assert.match(out, new RegExp(`^  ${name}\\b`, "m"))
  }
  for (const { name, options } of COMMANDS) {
    const { exit, out } = await cli(fake, [name, "--help"])
    assert.equal(exit, 0)
    for (const option of Object.keys(options ?? {})) assert.ok(out.includes(`--${option}`), option)
  }
  assert.equal((await cli(fake, ["--version"])).out, `${VERSION}\n`)
  assert.deepEqual(fake.requests, [])
})

test("without a sign-in a command says how to get one", async (t) => {
  const fake = await FakeServer.start(t)
  const ran = await cli(fake, ["offers"], { PROXYJAM_API_KEY: "" })
  assert.deepEqual([ran.exit, ran.error.code], [3, "sign_in_needed"])
  assert.match(ran.error.hint, /login/)
})

test("login, status and logout", async (t) => {
  const fake = await FakeServer.start(t)
  fake.granted = "catalog:read orders:read wallet:read"
  const env = {
    PROXYJAM_MCP_URL: fake.url,
    PROXYJAM_CONFIG_DIR: await mkdtemp(join(tmpdir(), "pj-cli-")),
  }
  let opened = 0
  const login = async (...argv: string[]) => {
    let out = ""
    const exit = await run(["login", ...argv], {
      env,
      out: (text) => void (out += text),
      err: (text) => {
        const url = /https?:\S+/.exec(text)?.[0]
        if (url) void fake.approve(url)
      },
      openBrowser: () => void (opened += 1),
    })
    return { exit, json: JSON.parse(out) }
  }

  const first = await login()
  assert.equal(first.exit, 0)
  assert.deepEqual(first.json, {
    signed_in: true,
    with: "browser",
    server: fake.url,
    can_see_orders: true,
    can_spend: false,
  })
  assert.equal(opened, 1)
  await login("--no-browser")
  assert.equal(opened, 1)

  const signedIn = { ...env, PROXYJAM_API_KEY: "" }
  assert.deepEqual((await cli(fake, ["status"], signedIn)).json, first.json)
  const { note, ...withKey } = (await cli(fake, ["status"])).json
  assert.deepEqual(withKey, { signed_in: true, with: "PROXYJAM_API_KEY", server: fake.url })
  assert.match(note, /spending included/)
  assert.deepEqual((await cli(fake, ["logout"], signedIn)).json, { signed_out: true })
  assert.equal((await cli(fake, ["status"], signedIn)).exit, 3)
  assert.deepEqual((await cli(fake, ["logout"], signedIn)).json, { signed_out: false })
})

test("the program itself exits with the code and keeps stderr to one JSON line", async (t) => {
  const fake = await FakeServer.start(t)
  const env = { ...process.env, PROXYJAM_MCP_URL: fake.url, PROXYJAM_API_KEY: "pj_wrong" }
  const failed = await promisify(execFile)(process.execPath, [MAIN, "offers"], { env }).then(
    () => assert.fail("it succeeded"),
    (error: { code: number; stdout: string; stderr: string }) => error,
  )
  assert.equal(failed.code, 3)
  assert.equal(failed.stdout, "")
  assert.equal(JSON.parse(failed.stderr).error.code, "api_key_rejected")
})

test("a reader that stops early ends the program quietly", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["list_offers"] = () =>
    JSON.stringify(Array.from({ length: 20_000 }, (_, id) => ({ id, name: "x".repeat(50) })))
  const { stdout, stderr } = await promisify(execFile)(
    "/bin/sh",
    ["-c", `"${process.execPath}" "${MAIN}" offers | head -2`],
    { env: { ...process.env, PROXYJAM_MCP_URL: fake.url, PROXYJAM_API_KEY: API_KEY } },
  )
  assert.match(stdout, /^\[\n\{"id":0/)
  assert.equal(stderr, "")
})
