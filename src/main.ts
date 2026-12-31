#!/usr/bin/env node
import { spawn } from "node:child_process"

import { run } from "./cli.ts"

// stderr is for one JSON error; Node's notes about experimental parts are not ours.
process.removeAllListeners("warning")

// The reader has what it wanted, as in `proxyjam offers | head`.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  process.exit(error.code === "EPIPE" ? 0 : 1)
})

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  openBrowser(url) {
    const [command, ...args] =
      process.platform === "darwin"
        ? ["open"]
        : process.platform === "win32"
          ? ["rundll32", "url.dll,FileProtocolHandler"]
          : ["xdg-open"]
    // No browser to open is fine: the address is on the screen.
    spawn(command!, [...args, url], { stdio: "ignore", detached: true })
      .on("error", () => {})
      .unref()
  },
})
