import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { get } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { Session } from "../src/auth.ts"
import { CliError, EXIT, type ExitCode } from "../src/errors.ts"
import { Store } from "../src/store.ts"
import { API_KEY, FakeServer } from "./fake-server.ts"

async function newStore(): Promise<Store> {
  return new Store(await mkdtemp(join(tmpdir(), "pj-auth-")))
}

function fails(exit: ExitCode, code: string): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof CliError, String(error))
    assert.deepEqual([error.exit, error.code], [exit, code])
    return true
  }
}

/** Signs in with the consent screen answered by `approve`. */
async function signIn(
  fake: FakeServer,
  session: Session,
  approve: (url: string) => Promise<unknown> = (url) => fake.approve(url),
) {
  return session.signIn({ onUrl: (url) => void approve(url), timeoutMs: 5_000 })
}

/** A store whose access token is over and whose refresh token still works. */
async function expired(fake: FakeServer): Promise<Store> {
  const store = await newStore()
  const saved = await signIn(fake, new Session({ server: fake.url, store }))
  await store.write({ ...saved, expires_at: Date.now() - 1 })
  fake.tokenRequests.length = 0
  return store
}

test("a server address with a login in it is refused and not repeated", async () => {
  for (const server of ["https://me:hunter2@proxyjam.com/mcp", "http://proxyjam.com/hunter2"]) {
    const store = await newStore()
    assert.throws(
      () => new Session({ server, store }),
      (error: Error) => /PROXYJAM_MCP_URL/.test(error.message) && !/hunter2/.test(error.message),
    )
  }
})

test("a sign-in asks for what the commands need and saves what was granted", async (t) => {
  const fake = await FakeServer.start(t)
  fake.granted = "catalog:read orders:read"
  const store = await newStore()
  const session = new Session({ server: fake.url, store })
  let asked = new URLSearchParams()

  const saved = await signIn(fake, session, async (url) => {
    asked = new URL(url).searchParams
    const page = await fake.approve(url)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /close this tab/)
  })

  assert.equal(asked.get("code_challenge_method"), "S256")
  assert.equal(asked.get("resource"), fake.url)
  assert.equal(asked.get("scope"), "catalog:read orders:read wallet:read orders:write")
  assert.deepEqual(fake.registrations, [
    {
      client_name: "ProxyJam CLI",
      redirect_uris: [asked.get("redirect_uri")],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
    },
  ])
  assert.deepEqual(saved.scopes, ["catalog:read", "orders:read"])
  assert.deepEqual(await store.read(), saved)
  assert.deepEqual(await session.headers(), { authorization: `Bearer ${fake.accessToken}` })
})

test("a refusal on the consent screen ends the sign-in", async (t) => {
  const fake = await FakeServer.start(t)
  const session = new Session({ server: fake.url, store: await newStore() })

  await assert.rejects(
    signIn(fake, session, (url) => fake.approve(url, { error: "access_denied" })),
    fails(EXIT.signIn, "access_denied"),
  )
})

test("an answer with a foreign state is refused and the real one still counts", async (t) => {
  const fake = await FakeServer.start(t)
  const session = new Session({ server: fake.url, store: await newStore() })

  await signIn(fake, session, async (url) => {
    const forged = await fake.approve(url, { state: "forged" })
    assert.equal(forged.status, 400)
    await fake.approve(url)
  })
  assert.equal(fake.tokenRequests.length, 1)
})

test("a request that is no address does not end the sign-in", async (t) => {
  const fake = await FakeServer.start(t)
  const session = new Session({ server: fake.url, store: await newStore() })

  await signIn(fake, session, async (url) => {
    const { port } = new URL(new URL(url).searchParams.get("redirect_uri")!)
    const status = await new Promise((done) => {
      get({ host: "127.0.0.1", port, path: "//" }, (res) => done(res.resume().statusCode))
    })
    assert.equal(status, 404)
    await fake.approve(url)
  })
  assert.equal(fake.tokenRequests.length, 1)
})

test("an answer from another issuer is refused", async (t) => {
  const fake = await FakeServer.start(t)
  const session = new Session({ server: fake.url, store: await newStore() })

  await assert.rejects(
    signIn(fake, session, (url) => fake.approve(url, { iss: "https://evil.example" })),
    fails(EXIT.refused, "sign_in_failed"),
  )
  assert.equal(fake.tokenRequests.length, 0)
})

test("a sign-in nobody finishes gives up", async (t) => {
  const fake = await FakeServer.start(t)
  const session = new Session({ server: fake.url, store: await newStore() })

  await assert.rejects(
    session.signIn({ onUrl: () => {}, timeoutMs: 50 }),
    fails(EXIT.signIn, "sign_in_timeout"),
  )
})

test("tokens never travel over plain http, nor to an endpoint that asks for it", async (t) => {
  const store = await newStore()
  assert.throws(
    () => new Session({ server: "http://proxyjam.com/mcp", store }),
    fails(EXIT.usage, "bad_arguments"),
  )

  const fake = await FakeServer.start(t)
  fake.overrides.set("/.well-known/oauth-authorization-server", (res) => {
    res.end(
      JSON.stringify({
        issuer: fake.origin,
        authorization_endpoint: "http://evil.example/authorize",
        token_endpoint: "http://evil.example/token",
        registration_endpoint: `${fake.origin}/oauth/register`,
      }),
    )
  })
  await assert.rejects(
    signIn(fake, new Session({ server: fake.url, store })),
    fails(EXIT.refused, "sign_in_failed"),
  )
})

test("two commands on one expired sign-in refresh it once", async (t) => {
  const fake = await FakeServer.start(t)
  const store = await expired(fake)

  const headers = await Promise.all(
    [1, 2, 3].map(() => new Session({ server: fake.url, store }).headers()),
  )

  assert.equal(fake.tokenRequests.length, 1)
  for (const header of headers) {
    assert.deepEqual(header, { authorization: `Bearer ${fake.accessToken}` })
  }
})

test("a token the server rejected is renewed once, whoever asks first", async (t) => {
  const fake = await FakeServer.start(t)
  const store = await newStore()
  const session = new Session({ server: fake.url, store })
  const saved = await signIn(fake, session)
  fake.tokenRequests.length = 0

  const rejected = { authorization: `Bearer ${saved.access_token}` }
  await Promise.all([session.renew(rejected), session.renew(rejected)])
  assert.equal(fake.tokenRequests.length, 1)
})

test("a connection revoked on the server signs the computer out", async (t) => {
  const fake = await FakeServer.start(t)
  const store = await expired(fake)
  fake.refreshToken = "another"

  await assert.rejects(
    new Session({ server: fake.url, store }).headers(),
    fails(EXIT.signIn, "sign_in_needed"),
  )
  assert.equal(await store.read(), null)
})

test("a refresh that could not be made keeps the sign-in", async (t) => {
  const fake = await FakeServer.start(t)
  const store = await expired(fake)
  fake.overrides.set("/oauth/token", (res) => void res.writeHead(503).end())

  await assert.rejects(
    new Session({ server: fake.url, store }).headers(),
    fails(EXIT.unavailable, "unavailable"),
  )
  assert.notEqual(await store.read(), null)
})

test("an API key wins over a saved sign-in and never touches the disk", async (t) => {
  const fake = await FakeServer.start(t)
  const store = new Store("/dev/null/nowhere")
  const session = new Session({ server: fake.url, store, apiKey: API_KEY })

  assert.deepEqual(await session.headers(), { "x-api-key": API_KEY })
  await assert.rejects(
    session.renew({ "x-api-key": API_KEY }),
    fails(EXIT.signIn, "api_key_rejected"),
  )
})

test("a sign-in for another server is not used here", async (t) => {
  const fake = await FakeServer.start(t)
  const other = await FakeServer.start(t)
  const store = await newStore()
  await signIn(fake, new Session({ server: fake.url, store }))

  await assert.rejects(
    new Session({ server: other.url, store }).headers(),
    fails(EXIT.signIn, "sign_in_needed"),
  )
})

test("signing in again ends the old connection, signing out ends the last", async (t) => {
  const fake = await FakeServer.start(t)
  const store = await newStore()
  const session = new Session({ server: fake.url, store })
  const first = await signIn(fake, session)
  const second = await signIn(fake, session)
  assert.deepEqual(fake.revoked, [first.refresh_token])

  assert.equal(await session.signOut(), true)
  assert.deepEqual(fake.revoked, [first.refresh_token, second.refresh_token])
  assert.equal(await store.read(), null)
  assert.equal(await session.signOut(), false)
})

test("signing out works while the server does not", async (t) => {
  const fake = await FakeServer.start(t)
  const store = await newStore()
  const session = new Session({ server: fake.url, store })
  await signIn(fake, session)
  fake.overrides.set("/oauth/revoke", (res) => void res.writeHead(503).end())

  await assert.rejects(session.signOut(), fails(EXIT.unavailable, "not_revoked"))
  assert.equal(await store.read(), null)
})
