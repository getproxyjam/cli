import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { Session } from "../src/auth.ts"
import { CliError } from "../src/errors.ts"
import { McpClient } from "../src/mcp.ts"
import { Store } from "../src/store.ts"
import { API_KEY, FakeServer, ProtocolFailure, ToolFailure } from "./fake-server.ts"
import { errors } from "./snapshot.ts"

function client(fake: FakeServer, apiKey: string = API_KEY, timeoutMs?: number): McpClient {
  const store = new Store("/dev/null/nowhere")
  return new McpClient(new Session({ server: fake.url, store, apiKey }), timeoutMs)
}

async function failure(call: Promise<unknown>): Promise<CliError> {
  try {
    await call
  } catch (error) {
    assert.ok(error instanceof CliError, String(error))
    return error
  }
  return assert.fail("the call succeeded")
}

for (const sse of [true, false]) {
  test(`a tool is called over ${sse ? "an event stream" : "plain JSON"}`, async (t) => {
    const fake = await FakeServer.start(t)
    fake.sse = sse
    fake.tools["get_order"] = (args) => ({ id: args["order_id"] })
    fake.tools["list_offers"] = () => '[{"id": 1}]'
    const mcp = client(fake)

    assert.deepEqual(await mcp.call("get_order", { order_id: "o1" }), { id: "o1" })
    assert.deepEqual(await mcp.call("list_offers", {}), [{ id: 1 }])
    assert.equal(fake.sessions.size, 1)
    await mcp.close()
    assert.equal(fake.sessions.size, 0)
  })
}

test("a session the server forgot is opened again", async (t) => {
  const fake = await FakeServer.start(t)
  const mcp = client(fake)
  await mcp.call("get_order", {})
  fake.sessions.clear()

  assert.deepEqual(await mcp.call("get_order", {}), {})
  assert.equal(fake.calls.length, 2)
})

test("a rejected access token is renewed and the call made once", async (t) => {
  const fake = await FakeServer.start(t)
  const store = new Store(await mkdtemp(join(tmpdir(), "pj-mcp-")))
  const session = new Session({ server: fake.url, store })
  await session.signIn({ onUrl: (url) => void fake.approve(url), timeoutMs: 5_000 })
  fake.accessToken = "rotated-elsewhere"

  await new McpClient(session).call("get_order", {})
  assert.equal(fake.calls.length, 1)
})

test("closing neither refreshes a token nor waits for one", async (t) => {
  const fake = await FakeServer.start(t)
  const store = new Store(await mkdtemp(join(tmpdir(), "pj-mcp-")))
  const session = new Session({ server: fake.url, store })
  await session.signIn({ onUrl: (url) => void fake.approve(url), timeoutMs: 5_000 })
  const mcp = new McpClient(session)
  await mcp.call("get_order", {})
  await store.write({ ...(await store.read())!, expires_at: Date.now() })
  const before = fake.tokenRequests.length

  await mcp.close()
  assert.equal(fake.tokenRequests.length, before)
  assert.equal(fake.sessions.size, 0)
})

test("a session that failed to start is closed too", async (t) => {
  const fake = await FakeServer.start(t)
  fake.refuseInitialized = true
  const mcp = client(fake)
  assert.equal((await failure(mcp.call("get_order", {}))).exit, 5)
  assert.equal(fake.sessions.size, 1)
  await mcp.close()
  assert.equal(fake.sessions.size, 0)
})

test("a rejected API key asks for another", async (t) => {
  const fake = await FakeServer.start(t)
  const error = await failure(client(fake, "pj_wrong").call("get_order", {}))
  assert.deepEqual([error.exit, error.code], [3, "api_key_rejected"])
})

/** What each failure of the server comes to here. */
const SORTED: Record<string, [exit: number, code: string, message: RegExp]> = {
  api_refused: [1, "NOT_FOUND", /^API says NOT_FOUND$/],
  api_conflict: [1, "CONFLICT", /^API says/],
  api_in_progress: [1, "OPERATION_IN_PROGRESS", /^API says/],
  api_held: [1, "OPERATION_HELD", /^API says/],
  api_scope_missing: [4, "permission_missing", /^API says/],
  api_key_rejected: [3, "api_key_rejected", /API key/],
  api_down: [5, "unavailable", /502/],
  api_timeout: [5, "unavailable", /answer/],
  api_disconnected: [5, "unavailable", /answer/],
  api_garbled: [5, "unavailable", /answer/],
  bad_arguments: [
    2,
    "bad_arguments",
    /^case: Input should be a valid string\nlimit: Input should be less than or equal to 100$/,
  ],
  connection_revoked: [3, "sign_in_needed", /revoked/],
  sign_in_unavailable: [5, "unavailable", /unavailable/],
  spending_not_allowed: [4, "permission_missing", /orders:write/],
  orders_not_allowed: [4, "permission_missing", /orders:read/],
}

test("every way the server fails has its exit code", async (t) => {
  assert.deepEqual(Object.keys(SORTED).sort(), Object.keys(errors).sort())
  const fake = await FakeServer.start(t)
  for (const [name, [exit, code, message]] of Object.entries(SORTED)) {
    fake.tools["get_order"] = () => {
      throw new ToolFailure(errors[name])
    }
    const error = await failure(client(fake).call("get_order", {}))
    assert.deepEqual([error.exit, error.code], [exit, code], name)
    assert.match(error.message, message)
  }
})

test("a tool's own refusal comes through, a protocol error is no answer", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["get_order"] = () => {
    throw new ToolFailure("Provide exactly one of these.")
  }
  const refused = await failure(client(fake).call("get_order", {}))
  assert.deepEqual([refused.exit, refused.message], [1, "Provide exactly one of these."])

  fake.tools["get_order"] = () => {
    throw new ProtocolFailure("Request cancelled")
  }
  const broken = await failure(client(fake).call("get_order", {}))
  assert.deepEqual([broken.exit, broken.code], [5, "unavailable"])
  assert.match(broken.message, /Request cancelled/)
})

test("a missing permission says which box to tick", async (t) => {
  const fake = await FakeServer.start(t)
  let scope = "orders:write"
  fake.tools["get_order"] = () => {
    throw new ToolFailure(`This tool needs the \`${scope}\` scope. No.`)
  }
  const mcp = client(fake)
  assert.match((await failure(mcp.call("get_order", {}))).hint!, /Allow spending from my wallet/)
  scope = "orders:read"
  assert.match((await failure(mcp.call("get_order", {}))).hint!, /Show my orders and proxies/)
})

test("a server that does not answer is a timeout", async (t) => {
  const fake = await FakeServer.start(t)
  fake.overrides.set("/mcp", () => {})
  const error = await failure(client(fake, API_KEY, 50).call("get_order", {}))
  assert.deepEqual([error.exit, error.code], [5, "timeout"])
})
