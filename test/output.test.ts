import assert from "node:assert/strict"
import { test } from "node:test"

import { CliError, EXIT } from "../src/errors.ts"
import { errorJson, redact, render } from "../src/output.ts"

test("passwords and reset links are masked at any depth, and nothing else is", () => {
  const order = {
    id: "o1",
    proxy_username: "u",
    proxy_password: "p",
    password: null,
    reset_url: "https://api.proxyjam.com/public/v1/orders/reset/token",
    nested: [{ password: "p2", payment_url: "https://pay.example/1" }],
  }

  assert.deepEqual(redact(order), {
    id: "o1",
    proxy_username: "u",
    proxy_password: "***",
    password: null,
    reset_url: "***",
    nested: [{ password: "***", payment_url: "https://pay.example/1" }],
  })
})

test("a list prints one row per line and stays valid JSON", () => {
  const page = { pagination: { next_cursor: null }, rows: [{ id: 1 }, { id: 2 }] }

  assert.equal(
    render(page),
    '{\n"pagination": {"next_cursor":null},\n"rows": [\n{"id":1},\n{"id":2}\n]\n}',
  )
  for (const value of [page, [], [1, [2]], {}, { a: [] }, "text", null]) {
    assert.deepEqual(JSON.parse(render(value)), value)
  }
})

test("an error carries a hint and details only when it has them", () => {
  assert.deepEqual(JSON.parse(errorJson(new CliError(EXIT.usage, "bad_arguments", "No"))), {
    error: { code: "bad_arguments", message: "No" },
  })
  assert.deepEqual(
    JSON.parse(
      errorJson(
        new CliError(EXIT.refused, "conflict", "No", {
          hint: "Try later",
          details: { password: "p" },
        }),
      ),
    ),
    {
      error: {
        code: "conflict",
        message: "No",
        hint: "Try later",
        details: { password: "***" },
      },
    },
  )
})
