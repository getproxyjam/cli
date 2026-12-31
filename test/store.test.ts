import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readdir, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

import { configDir, type SignIn, Store } from "../src/store.ts"

const SIGN_IN: SignIn = {
  server: "https://proxyjam.com/mcp",
  client_id: "c1",
  token_endpoint: "https://api.proxyjam.com/oauth/token",
  revocation_endpoint: "https://api.proxyjam.com/oauth/revoke",
  access_token: "a1",
  expires_at: 1,
  refresh_token: "r1",
  scopes: ["catalog:read"],
}

async function directory(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), "pj-store-")), "proxyjam")
}

test("a sign-in is kept for its owner alone and read back", async () => {
  const dir = await directory()
  const store = new Store(dir)
  await store.write(SIGN_IN)

  assert.deepEqual(await store.read(), SIGN_IN)
  assert.deepEqual(await readdir(dir), ["credentials.json"])
  if (process.platform !== "win32") {
    assert.equal((await stat(join(dir, "credentials.json"))).mode & 0o777, 0o600)
    assert.equal((await stat(dir)).mode & 0o777, 0o700)
  }
})

test("no file, a damaged file and a foreign one all read as signed out", async () => {
  const dir = await directory()
  const store = new Store(dir)
  assert.equal(await store.read(), null)

  await store.write(SIGN_IN)
  for (const text of ['{"server": "https://pro', "[]", "null", '{"server": 1}']) {
    await writeFile(join(dir, "credentials.json"), text)
    assert.equal(await store.read(), null)
  }
})

test("clearing twice is fine", async () => {
  const store = new Store(await directory())
  await store.write(SIGN_IN)
  await store.clear()
  await store.clear()
  assert.equal(await store.read(), null)
})

test("two holders of the lock never overlap, and a failure gives it back", async () => {
  const dir = await directory()
  let inside = 0
  const work = async (): Promise<void> => {
    inside += 1
    assert.equal(inside, 1)
    await sleep(30)
    inside -= 1
  }
  await assert.rejects(
    new Store(dir).withLock(() => Promise.reject(new Error("broken"))),
    /broken/,
  )
  await Promise.all([1, 2, 3].map(() => new Store(dir).withLock(work)))
  assert.equal(inside, 0)
})

test("the lock of a killed process is free at once", { timeout: 5_000 }, async () => {
  const dir = await directory()
  const holder = spawn(process.execPath, [
    "--input-type=module",
    "--eval",
    `import { Store } from ${JSON.stringify(new URL("../src/store.ts", import.meta.url).href)}
     await new Store(${JSON.stringify(dir)}).withLock(async () => {
       console.log("held")
       await new Promise((done) => setTimeout(done, 60_000))
     })`,
  ])
  await once(holder.stdout, "data")
  holder.kill("SIGKILL")
  await once(holder, "exit")

  assert.equal(await new Store(dir).withLock(async () => "done"), "done")
})

test("a holder that slept for an hour keeps its lock", async () => {
  const dir = await directory()
  const order: string[] = []
  const first = new Store(dir).withLock(async () => {
    const hourAgo = Date.now() / 1000 - 3600
    await utimes(join(dir, "credentials.lock"), hourAgo, hourAgo)
    await sleep(200)
    order.push("first is done")
  })
  await sleep(20)
  const second = new Store(dir).withLock(async () => void order.push("second"))
  await Promise.all([first, second])
  assert.deepEqual(order, ["first is done", "second"])
})

test("a folder that cannot be written says so and names the way out", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "pj-store-")), "file")
  await writeFile(file, "")
  const error = await new Store(join(file, "proxyjam")).withLock(async () => {}).catch((e) => e)
  assert.equal(error.code, "cannot_write")
  assert.match(error.hint, /PROXYJAM_CONFIG_DIR/)
})

test("the settings folder follows the platform and an override", () => {
  assert.equal(configDir({ PROXYJAM_CONFIG_DIR: "/x" }, "linux", "/home/u"), "/x")
  assert.equal(
    configDir({ XDG_CONFIG_HOME: "/cfg" }, "linux", "/home/u"),
    join("/cfg", "proxyjam"),
  )
  assert.equal(configDir({}, "darwin", "/Users/u"), join("/Users/u", ".config", "proxyjam"))
  assert.equal(configDir({ APPDATA: "/app" }, "win32", "/u"), join("/app", "proxyjam"))
})
