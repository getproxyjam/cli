import type { Command } from "../command.ts"
import { ACCOUNT_COMMANDS } from "./account.ts"
import { PROXY_COMMANDS } from "./proxies.ts"
import { PURCHASE_COMMANDS } from "./purchases.ts"
import { READ_COMMANDS } from "./reads.ts"
import { SETTINGS_COMMANDS } from "./settings.ts"

export const COMMANDS: Command[] = [
  ...ACCOUNT_COMMANDS,
  ...READ_COMMANDS,
  ...PURCHASE_COMMANDS,
  ...SETTINGS_COMMANDS,
  ...PROXY_COMMANDS,
]
