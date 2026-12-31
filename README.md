# ProxyJam CLI

[ProxyJam](https://proxyjam.com) from the terminal, made for AI agents that work in one: Claude Code,
Codex, Cursor and others. It finds, buys and manages proxies, tests them, and writes them to a file.

```bash
npx -y proxyjam --help
```

It needs Node.js 22.19 or newer. To install it for good: `npm install -g proxyjam`.

## Signing in

```bash
proxyjam login
```

The browser opens and shows what the CLI may do:

- "Allow spending from my wallet" is a box of its own, unticked. It is needed to buy and renew, and for
  every change to a proxy, such as its allowed IP addresses or protocol. If an agent should never spend
  your money, leave it unticked.
- Your orders are needed to list, test and export your proxies. When the page has a "Show my orders and
  proxies" box, tick it.

`proxyjam status` shows what was granted.

`login` prints the address to stderr at once and waits up to 10 minutes for you, so an agent should run
it in the background or with a long timeout. `proxyjam logout` ends the connection; you can also end it
from the dashboard.

Where there is no browser, such as a cloud sandbox or a server, set `PROXYJAM_API_KEY` to a key from the
dashboard. An API key can always spend the wallet.

## Commands

| Command | What it does |
|---|---|
| `login`, `logout`, `status` | Sign in, sign out, see what you may do |
| `offers [--kind --country --region --city]` | Proxies on sale, with prices |
| `orders [--status --limit --cursor]` | Your orders; one order is one proxy |
| `order <order_id>` | One order and its proxy |
| `traffic [order_id]` | Traffic used in the last 7 days |
| `balance [currency]` | Wallet balances |
| `transactions [currency]`, `transaction <id>` | Wallet transactions |
| `buy <offer_id> [--quantity --option …]` | Buy proxies |
| `extend <order_id> --months <n>` or `--option <n>` | Extend a proxy |
| `bandwidth <order_id> <gb>` | Add traffic to a residential or datacenter proxy |
| `auto-renew <order_id> on\|off` | Renewal from the wallet |
| `allow-ips <order_id> <ip…>` or `--clear` | IP addresses allowed to use a proxy |
| `protocol <order_id> http\|socks5` | Switch the protocol |
| `sync <order_id>` | Reread a residential or datacenter proxy: its address, password and expiry |
| `reset-ip <order_id>` | A new IP address for a mobile proxy |
| `check <order_id>` | Test a proxy from your computer: its IP address, country and speed |
| `export [--out <file> --format plain\|url]` | All your proxies as `host:port:user:pass` or as URLs |

`proxyjam <command> --help` shows the options of one command.

## Buying

`buy`, `extend` and `bandwidth` charge nothing until you confirm. The first run shows the price and the
exact command that pays:

```console
$ proxyjam buy 42 --quantity 2
{
  "charged": false,
  ...
  "quote": {"currency": "USD", "price_per_proxy": …, "quantity": 2, "amount": …},
  "confirm_command": "proxyjam buy 42 --quantity 2 --key=5f0c… --confirm"
}
```

`quote_note` says what the price leaves out. Extra traffic, and an extension paid in Stars, have no figure:
there it says how the price is worked out.

The `--key` names the payment. If the command ends without an answer, run it again at once with the
same key: a retry is not charged again. After a day, look at `transactions` first
(`transactions STAR` for a payment in Stars). The CLI does not repeat a payment by itself.

`--confirm` protects against accidents, not against an agent that decides to pay: an agent with shell
access can run the second command too. The spending box at sign-in is what forbids it.

## Output

- stdout holds JSON, one row per line; `export` without `--out` prints one proxy per line.
- An error is one line of JSON on stderr: `{"error": {"code": …, "message": …, "hint": …}}`.
- In JSON, proxy passwords and IP reset links are printed as `***`. `--show-secrets` prints them, and
  `export --out proxies.txt` writes them to a file only you can read, so they stay out of a model's
  context. On Windows the permissions of the folder decide who else can read it.

| Exit code | Meaning |
|---|---|
| 0 | Done |
| 1 | Refused, or the proxy does not work |
| 2 | Wrong arguments |
| 3 | Sign-in needed |
| 4 | Permission missing |
| 5 | No answer from ProxyJam: a network problem, a timeout or a server error |

## Settings

| Variable | Meaning |
|---|---|
| `PROXYJAM_API_KEY` | Use this API key instead of the saved sign-in |
| `PROXYJAM_CONFIG_DIR` | Where the sign-in is kept, in a file only you can read |
| `HTTPS_PROXY`, `NO_PROXY` | The proxy your own network requires, for calls to ProxyJam |

`check` sends one small request through the proxy to `https://proxyjam.com/cdn-cgi/trace`.

## MCP

The CLI talks to the ProxyJam MCP server, `https://proxyjam.com/mcp`. An assistant that supports MCP can
use it directly: see the [documentation](https://docs.proxyjam.com) and the
[plugins for Claude Code and Cursor](https://github.com/getproxyjam/claude-plugin).

## Contributing

This repository is published from ProxyJam's own one: an accepted pull request is applied there and comes
back with the next release. `npm ci && npm test && npm run typecheck` runs the checks; they need no
network and no account.

MIT licence. Security reports: see [SECURITY.md](SECURITY.md).
