/**
 * What the server says when a call fails, sorted by what the caller can do about
 * it. The words are the server's: `test/tools.json` holds each of them as it is.
 */
import { CliError, EXIT, PROGRAM, signInNeeded, unavailable, usage } from "./errors.ts"
import { isRecord, parseJson } from "./json.ts"

/** The code of a failure in words this program does not know. */
export const UNRECOGNISED = "tool_failed"

/** `rejection` is what to say when the API does not take the credentials. */
export function toolError(text: string, rejection: CliError): CliError {
  const http = /^HTTP (\d{3}) [^(]*\(correlation_id=[^)]*\): (.*)$/s.exec(text)
  if (http) {
    const status = Number(http[1])
    return status === 401 ? rejection : httpError(status, http[2]!)
  }
  const scope = /^This tool needs the `([^`]+)` scope/.exec(text)
  if (scope) return permissionMissing(text, scope[1]!)
  if (text.startsWith("This ProxyJam connection was revoked")) return signInNeeded(text)
  if (/^\d+ validation errors? for /.test(text)) return usage(invalidArguments(text))
  if (text.startsWith("ProxyJam sign-in is temporarily unavailable")) return unavailable(text)
  if (/^(Error calling tool|Upstream request timed out)/.test(text)) {
    return unavailable("ProxyJam did not get an answer to this request")
  }
  return new CliError(EXIT.refused, UNRECOGNISED, text)
}

/** An API refusal: its body is `{"error": {code, message, details}}` when it is ours. */
export function httpError(status: number, body: string): CliError {
  if (status >= 500) {
    return unavailable(`ProxyJam answered HTTP ${status}`, "Try again in a minute.")
  }
  const parsed = parseJson(body)
  const error = isRecord(parsed) && isRecord(parsed["error"]) ? parsed["error"] : {}
  const { code, message, details } = error
  const text = typeof message === "string" ? message : body || `ProxyJam answered HTTP ${status}`
  const scope = isRecord(details) ? details["required_scope"] : undefined
  if (status === 403 && typeof scope === "string") return permissionMissing(text, scope)
  return new CliError(EXIT.refused, typeof code === "string" ? code : "refused", text, {
    details: isRecord(details) && Object.keys(details).length ? details : undefined,
  })
}

/** `name: what is wrong`, a line each, out of the server's longer report. */
function invalidArguments(report: string): string {
  return report
    .split("\n")
    .slice(1)
    .filter((line) => !line.startsWith("    "))
    .map((line) => line.replace(/ \[type=.*$/, ""))
    .join("\n")
    .replaceAll("\n  ", ": ")
}

const CONSENT_BOXES: Record<string, string> = {
  "orders:read": "Show my orders and proxies",
  // The API keeps free changes to a proxy under this one too.
  "orders:write": "Allow spending from my wallet",
}

function permissionMissing(message: string, scope: string): CliError {
  const box = CONSENT_BOXES[scope]
  return new CliError(EXIT.permission, "permission_missing", message, {
    hint: box
      ? `Ask the account owner. If they agree, run \`${PROGRAM} login\` again and have them tick "${box}".`
      : `Run \`${PROGRAM} login\` again to grant it.`,
  })
}
