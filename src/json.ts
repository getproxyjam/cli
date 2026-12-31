import { unavailable } from "./errors.ts"

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** `value` where the server promises an object; anything else is no usable answer. */
export function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw unavailable("ProxyJam sent an unexpected answer")
  return value
}

/** `undefined` when `text` is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
