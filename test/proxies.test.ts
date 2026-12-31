import assert from "node:assert/strict"
import { mkdtemp, open, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { checkProxy, type Endpoint, endpointOf, formatEndpoint } from "../src/proxies.ts"
import { httpProxy, LOGIN, silentProxy, socksProxy, tracePage } from "./fake-proxies.ts"
import { FakeServer } from "./fake-server.ts"
import { cli } from "./helpers.ts"

function endpoint(port: number, change: Partial<Endpoint> = {}): Endpoint {
  return { protocol: "http", host: "127.0.0.1", port, ...LOGIN, ...change }
}

for (const protocol of ["http", "socks5"] as const) {
  test(`a working ${protocol} proxy reports its address`, async (t) => {
    const url = await tracePage(t)
    const port = protocol === "http" ? await httpProxy(t) : await socksProxy(t)
    const { latency_ms, ...result } = await checkProxy(endpoint(port, { protocol }), {
      url,
      timeoutMs: 5_000,
    })
    assert.deepEqual(result, { ok: true, exit_ip: "203.0.113.7", country: "DE" })
    assert.ok(latency_ms! >= 0)
  })

  test(`a ${protocol} proxy that refuses the login says so, without the login`, async (t) => {
    const url = await tracePage(t)
    const port = protocol === "http" ? await httpProxy(t) : await socksProxy(t)
    const wrong = endpoint(port, { protocol, password: "wrong-secret" })
    const result = await checkProxy(wrong, { url, timeoutMs: 5_000 })
    assert.equal(result.ok, false)
    assert.match(result.error!, /login/)
    assert.doesNotMatch(JSON.stringify(result), /wrong-secret/)
  })
}

test("a proxy that is down, slow, or answers something else is not ok", async (t) => {
  const url = await tracePage(t)
  const closed = await checkProxy(endpoint(1), { url, timeoutMs: 5_000 })
  assert.match(closed.error!, /ECONNREFUSED/)

  const refusing = await checkProxy(endpoint(await httpProxy(t, 403)), { url, timeoutMs: 5_000 })
  assert.match(refusing.error!, /403/)

  const page = await tracePage(t, "<html>captive portal</html>")
  const odd = await checkProxy(endpoint(await httpProxy(t)), { url: page, timeoutMs: 5_000 })
  assert.equal(odd.ok, false)

  const silent = await silentProxy(t)
  for (const protocol of ["http", "socks5"] as const) {
    const slow = await checkProxy(endpoint(silent, { protocol }), { url, timeoutMs: 100 })
    assert.match(slow.error!, /in time/)
  }
})

const STATIC = {
  id: "o1",
  proxy_host: "203.0.113.1",
  proxy_port: 8080,
  proxy_username: "u",
  proxy_password: "p",
  proxy_protocol: "HTTP",
}
const MOBILE = {
  id: "o2",
  type: "mobile",
  host: "gw.proxyjam.com",
  port: 24534,
  username: "m",
  password: "p",
  protocol: "SOCKS5",
}

test("an endpoint is read off either shape of an order", () => {
  assert.deepEqual(endpointOf(STATIC), {
    protocol: "http",
    host: "203.0.113.1",
    port: 8080,
    username: "u",
    password: "p",
  })
  assert.equal(endpointOf(MOBILE)?.protocol, "socks5")
  assert.equal(endpointOf(MOBILE)?.host, "gw.proxyjam.com")
  assert.equal(endpointOf({ ...STATIC, proxy_host: null }), null)
  assert.equal(endpointOf({}), null)
})

test("an endpoint is written as fields or as a URL", () => {
  const plain = endpoint(8080)
  assert.equal(formatEndpoint(plain, "plain"), "127.0.0.1:8080:user:p:a@ss/w%rd")
  assert.equal(formatEndpoint(plain, "url"), "http://user:p%3Aa%40ss%2Fw%25rd@127.0.0.1:8080")
  const v6 = { ...plain, host: "2001:db8::1", protocol: "socks5" as const, username: null }
  assert.equal(formatEndpoint(v6, "url"), "socks5://[2001:db8::1]:8080")
  assert.equal(formatEndpoint(v6, "plain"), "[2001:db8::1]:8080")
})

test("check exits by what it found", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["get_order"] = () => ({ ...STATIC, proxy_host: "127.0.0.1", proxy_port: 1 })
  const dead = await cli(fake, ["check", "0b6a7c1e"])
  assert.equal(dead.exit, 1)
  assert.equal(dead.json.ok, false)
  assert.equal(dead.json.order_id, "0b6a7c1e")
  assert.equal(dead.json.host, "127.0.0.1")
  assert.match(dead.json.hint, /whitelisted_ips/)

  fake.tools["get_order"] = () => ({ id: "o1", status: "paid", proxy_host: null })
  const waiting = await cli(fake, ["check", "0b6a7c1e"])
  assert.deepEqual([waiting.exit, waiting.error.code], [1, "no_proxy_yet"])
  assert.match(waiting.error.message, /paid/)
})

/** Three orders over two pages, one of them without a proxy. */
function pages(fake: FakeServer): void {
  fake.tools["list_my_orders"] = ({ cursor }) =>
    cursor === "c2"
      ? { pagination: { next_cursor: null }, rows: [{ ...STATIC, proxy_port: 8081 }] }
      : {
          pagination: { next_cursor: "c2" },
          rows: [STATIC, { id: "o3", proxy_host: null }],
        }
}

test("export prints the proxies of every page", async (t) => {
  const fake = await FakeServer.start(t)
  pages(fake)
  const ran = await cli(fake, ["export"])
  assert.equal(ran.exit, 0)
  assert.equal(ran.out, "203.0.113.1:8080:u:p\n203.0.113.1:8081:u:p\n")
  assert.deepEqual(
    fake.calls.map(({ args }) => args),
    [
      { status: "provisioned", limit: 100, response_format: "json" },
      { status: "provisioned", limit: 100, cursor: "c2", response_format: "json" },
    ],
  )
  const urls = await cli(fake, ["export", "--format", "url"])
  assert.match(urls.out, /^http:\/\/u:p@203\.0\.113\.1:8080\n/)
  assert.equal((await cli(fake, ["export", "--format", "csv"])).exit, 2)
})

test("export --out keeps the passwords out of the output", async (t) => {
  const fake = await FakeServer.start(t)
  pages(fake)
  const out = join(await mkdtemp(join(tmpdir(), "pj-export-")), "proxies.txt")
  const ran = await cli(fake, ["export", "--out", out])
  assert.deepEqual(ran.json, { written: 2, skipped: 1, path: out })
  assert.equal(await readFile(out, "utf8"), "203.0.113.1:8080:u:p\n203.0.113.1:8081:u:p\n")
  if (process.platform !== "win32") assert.equal((await stat(out)).mode & 0o777, 0o600)
})

test("export replaces a file only when told to, and keeps it private", async (t) => {
  const fake = await FakeServer.start(t)
  pages(fake)
  const out = join(await mkdtemp(join(tmpdir(), "pj-export-")), "proxies.txt")
  await writeFile(out, "mine", { mode: 0o644 })

  const refused = await cli(fake, ["export", "--out", out])
  assert.deepEqual([refused.exit, refused.error.code], [2, "file_exists"])
  assert.equal(await readFile(out, "utf8"), "mine")

  // Whoever has the old file open, while others could, must not get the passwords.
  const reader = await open(out)
  assert.equal((await cli(fake, ["export", "--out", out, "--force"])).exit, 0)
  assert.equal(await reader.readFile("utf8"), "mine")
  await reader.close()
  assert.match(await readFile(out, "utf8"), /^203/)
  assert.deepEqual(await readdir(dirname(out)), ["proxies.txt"])
  if (process.platform !== "win32") assert.equal((await stat(out)).mode & 0o777, 0o600)
})

test("export with nothing to write writes nothing", async (t) => {
  const fake = await FakeServer.start(t)
  fake.tools["list_my_orders"] = () => ({ pagination: { next_cursor: null }, rows: [] })
  const out = join(await mkdtemp(join(tmpdir(), "pj-export-")), "proxies.txt")
  const ran = await cli(fake, ["export", "--out", out])
  assert.deepEqual([ran.exit, ran.error.code], [1, "nothing_to_export"])
  await assert.rejects(stat(out), { code: "ENOENT" })
})
