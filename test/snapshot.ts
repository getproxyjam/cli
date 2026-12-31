/** What the server takes and how it fails, as `make cli-tools` wrote it down. */
import { readFile } from "node:fs/promises"

export interface Schema {
  type?: string
  anyOf?: Schema[]
  enum?: unknown[]
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  maxItems?: number
  items?: Schema
  properties?: Record<string, Schema>
  required?: string[]
}

export const { tools, errors } = JSON.parse(
  await readFile(new URL("tools.json", import.meta.url), "utf8"),
) as {
  tools: Record<string, { scope: string; input: Schema }>
  /** The text of each failure, by what went wrong. */
  errors: Record<string, string>
}
