import type { CliError } from "./errors.ts"
import { isRecord } from "./json.ts"

const SECRET_FIELDS = new Set(["password", "proxy_password", "reset_url"])

/** The value with every proxy password and IP reset link replaced by `***`. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_FIELDS.has(key) && item !== null ? "***" : redact(item),
    ]),
  )
}

/**
 * JSON with one top-level field or list row per line: short for a model to
 * read, and `head` or `grep` still cut it between rows.
 */
export function render(value: unknown): string {
  if (!isRecord(value)) return Array.isArray(value) ? rows(value) : JSON.stringify(value)
  const fields = Object.entries(value).map(
    ([key, item]) =>
      `${JSON.stringify(key)}: ${Array.isArray(item) ? rows(item) : JSON.stringify(item)}`,
  )
  return fields.length ? `{\n${fields.join(",\n")}\n}` : "{}"
}

export function errorJson({ code, message, hint, details }: CliError): string {
  return JSON.stringify({ error: { code, message, hint, details: redact(details) } })
}

function rows(list: unknown[]): string {
  return list.length ? `[\n${list.map((row) => JSON.stringify(row)).join(",\n")}\n]` : "[]"
}
