import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { run } from "../src/cli.ts"
import { API_KEY, type FakeServer } from "./fake-server.ts"

export interface Ran {
  exit: number
  out: string
  /** stdout as JSON. */
  json: any
  /** The error object on stderr. */
  error: any
}

/** Runs one command line against `fake`, with an API key unless `env` says otherwise. */
export async function cli(
  fake: FakeServer,
  argv: string[],
  env: NodeJS.ProcessEnv = {},
): Promise<Ran> {
  let out = ""
  let err = ""
  const exit = await run(argv, {
    env: {
      PROXYJAM_MCP_URL: fake.url,
      PROXYJAM_API_KEY: API_KEY,
      PROXYJAM_CONFIG_DIR: await mkdtemp(join(tmpdir(), "pj-cli-")),
      ...env,
    },
    out: (text) => void (out += text),
    err: (text) => void (err += text),
    openBrowser: () => {},
  })
  return {
    exit,
    out,
    json: tryJson(out),
    error: (tryJson(err.trim().split("\n").at(-1) ?? "") as any)?.error,
  }
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
