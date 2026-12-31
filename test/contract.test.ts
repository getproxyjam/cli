/**
 * Every call the CLI makes, against what the server's tools take. `tools.json` is
 * written from the server itself; a tool that changes fails here, not at a user's.
 */
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"

import { COMMANDS } from "../src/commands/index.ts"
import { SCOPES } from "../src/oauth.ts"
import { FakeServer } from "./fake-server.ts"
import { cli } from "./helpers.ts"
import { type Schema, tools } from "./snapshot.ts"

const KNOWN_RULES = new Set([
  ...["type", "anyOf", "enum", "minimum", "maximum", "minLength", "maxLength", "pattern"],
  ...["maxItems", "items", "properties", "required", "additionalProperties", "default"],
])

/** What is wrong with `value`; an unknown rule is an error, not a pass. */
function problems(schema: Schema, value: unknown, at: string): string[] {
  const unknown = Object.keys(schema).filter((rule) => !KNOWN_RULES.has(rule))
  if (unknown.length) return [`${at}: this test does not know the rule ${unknown.join(", ")}`]
  if (schema.anyOf) {
    const tried = schema.anyOf.map((option) => problems(option, value, at))
    return tried.some((found) => !found.length) ? [] : tried.flat()
  }
  if (schema.enum && !schema.enum.includes(value)) return [`${at}: ${value} is not allowed`]
  const say = (ok: boolean, what: string): string[] => (ok ? [] : [`${at}: ${what}`])
  switch (schema.type) {
    case "null":
      return say(value === null, "not null")
    case "boolean":
      return say(typeof value === "boolean", "not a boolean")
    case "integer":
      return say(
        Number.isInteger(value) &&
          (value as number) >= (schema.minimum ?? -Infinity) &&
          (value as number) <= (schema.maximum ?? Infinity),
        `${value} is not an integer in range`,
      )
    case "string":
      return say(
        typeof value === "string" &&
          value.length >= (schema.minLength ?? 0) &&
          value.length <= (schema.maxLength ?? Infinity) &&
          new RegExp(schema.pattern ?? "").test(value),
        `${value} is not a string that fits`,
      )
    case "array":
      if (!Array.isArray(value)) return [`${at}: not a list`]
      return [
        ...say(value.length <= (schema.maxItems ?? Infinity), "too long"),
        ...value.flatMap((item, i) => problems(schema.items ?? {}, item, `${at}[${i}]`)),
      ]
    case "object": {
      const args = value as Record<string, unknown>
      const missing = (schema.required ?? []).filter((name) => !(name in args))
      return [
        ...missing.map((name) => `${at}.${name}: missing`),
        ...Object.entries(args).flatMap(([name, arg]) => {
          const rule = schema.properties?.[name]
          return rule ? problems(rule, arg, `${at}.${name}`) : [`${at}.${name}: no such argument`]
        }),
      ]
    }
    default:
      return [`${at}: this test does not know the type ${schema.type}`]
  }
}

const ID = "0b6a7c1e-0000-4000-8000-000000000000"
const PAY = "--key 0b6a7c1e-key --confirm"

/** Each command with every option it has. */
const LINES = [
  "offers --kind mobile --country us --region Texas --city Dallas",
  "orders --status provisioned --limit 100 --cursor c",
  `order ${ID}`,
  "traffic",
  `traffic ${ID}`,
  "balance",
  "balance star",
  "transactions star --limit 100 --cursor c",
  `transaction ${ID}`,
  `buy 1 --quantity 50 --option 0 --payment-method stripe --currency usd --promo P --auto-renew ${PAY}`,
  `buy 1 --period 360 ${PAY}`,
  "buy 1",
  `extend ${ID} --months 24 ${PAY}`,
  `extend ${ID} --option 0 --currency star ${PAY}`,
  `bandwidth ${ID} 1 ${PAY}`,
  `auto-renew ${ID} on`,
  `allow-ips ${ID} 1.1.1.1`,
  `allow-ips ${ID} --clear`,
  `protocol ${ID} http`,
  `protocol ${ID} socks5`,
  `sync ${ID}`,
  `reset-ip ${ID}`,
  `check ${ID}`,
  "export --status provisioned --format url",
]

/** Options and commands that never reach a tool. */
const LOCAL_COMMANDS = ["login", "logout", "status"]
const LOCAL_OPTIONS = ["out", "force"]

const used = new Set<string>()

test("every command sends what its tool takes, and every tool has a command", async (t) => {
  const fake = await FakeServer.start(t)
  for (const line of LINES) {
    fake.calls.length = 0
    await cli(fake, line.split(" "))
    assert.ok(fake.calls.length, `${line}: called nothing`)
    for (const { tool, args } of fake.calls) {
      assert.ok(tools[tool], `${line}: the server has no ${tool}`)
      assert.deepEqual(problems(tools[tool].input, args, tool), [], line)
      used.add(tool)
    }
  }
  assert.deepEqual([...used].sort(), Object.keys(tools).sort())
})

test("the calls above cover every command and option", () => {
  const missing = COMMANDS.filter(({ name }) => !LOCAL_COMMANDS.includes(name)).flatMap(
    ({ name, options = {} }) => {
      const lines = LINES.filter((line) => line.split(" ")[0] === name).join(" ")
      if (!lines) return [name]
      return Object.keys(options)
        .filter((option) => !LOCAL_OPTIONS.includes(option))
        .filter((option) => !lines.split(" ").includes(`--${option}`))
        .map((option) => `${name} --${option}`)
    },
  )
  assert.deepEqual(missing, [])
})

test("signing in asks for the permissions the tools need, and no others", () => {
  const needed = new Set(Object.values(tools).map(({ scope }) => scope))
  assert.deepEqual(SCOPES.split(" ").sort(), [...needed].sort())
})

test("the README names every command", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8")
  const missing = COMMANDS.filter(({ name }) => !readme.includes(`\`${name}`))
  assert.deepEqual(missing.map(({ name }) => name), [])
})
