import type { Command, Context } from "../command.ts"
import { signInNeeded } from "../errors.ts"

const SIGN_IN_MINUTES = 10

/** What the caller can do here; `null` when not signed in. */
async function access({ session }: Context): Promise<Record<string, unknown> | null> {
  if (session.usesApiKey) {
    return {
      signed_in: true,
      with: "PROXYJAM_API_KEY",
      server: session.server,
      note: "The key is not checked here. One from the dashboard may do everything, spending included.",
    }
  }
  const signIn = await session.saved()
  return (
    signIn && {
      signed_in: true,
      with: "browser",
      server: session.server,
      can_see_orders: signIn.scopes.includes("orders:read"),
      can_spend: signIn.scopes.includes("orders:write"),
    }
  )
}

export const ACCOUNT_COMMANDS: Command[] = [
  {
    name: "login",
    summary: "Sign in through the browser; a person approves it and picks the permissions",
    options: {
      "no-browser": { help: "Only print the address, do not open it" },
    },
    notes: [
      `The address is printed to stderr at once; the command then waits up to ${SIGN_IN_MINUTES} minutes,`,
      "so run it in the background or with a long timeout, and show the person the address.",
      "The browser must be on this computer. Where there is none, set PROXYJAM_API_KEY.",
      'On the page, "Allow spending from my wallet" is a separate box, unticked. Buying, renewing',
      "and every change to a proxy need it.",
    ].join("\n"),
    async run(context, input) {
      const { session, io } = context
      await session.signIn({
        onUrl(url) {
          io.err(`Open this page to sign in to ProxyJam:\n${url}\n`)
          if (!input.flag("no-browser")) io.openBrowser(url)
        },
        timeoutMs: SIGN_IN_MINUTES * 60_000,
      })
      return {
        json: {
          ...(await access(context)),
          ...(session.usesApiKey && {
            note: "Signed in, but PROXYJAM_API_KEY is set and is used instead.",
          }),
        },
      }
    },
  },
  {
    name: "logout",
    summary: "Sign out and end the connection",
    async run({ session }) {
      return { json: { signed_out: await session.signOut() } }
    },
  },
  {
    name: "status",
    summary: "Whether you are signed in, and what you may do",
    async run(context) {
      const json = await access(context)
      if (!json) throw signInNeeded("Not signed in to ProxyJam")
      return { json }
    },
  },
]
