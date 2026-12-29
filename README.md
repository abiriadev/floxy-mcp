# floxy-mcp

A read-only [MCP](https://modelcontextprotocol.io) server for the [Floxy](https://floxy.io) proxy API, running on Cloudflare Workers.

It lets an AI assistant answer questions such as "how much bandwidth do I have left?", "which plans are active?" or "what did I spend on ISP proxies this year?". It never purchases or changes anything: every tool maps to a `GET` request.

## Tools

| Tool                   | What it returns                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `get_account_overview` | Wallet balance, plan counts by type, and usage, expiry and warnings for every active plan. Start here.                         |
| `get_balance`          | Wallet balance in USD.                                                                                                         |
| `get_plans_summary`    | Active / expired plan counts by type and the list of active plans.                                                             |
| `list_plans`           | Every plan ever purchased with status and purchase facts. Filters: `status`, `type`, `limit`; `include_usage` adds live usage. |
| `get_plan_usage`       | Total / used / remaining GB, percent used, expiry and days left for one plan.                                                  |
| `get_plan`             | Plan details and proxy credentials. Passwords are masked unless `include_credentials` is true.                                 |
| `get_spending_summary` | Purchase totals grouped by plan type, month, year or payment method, with an optional date range.                              |
| `get_api_status`       | Health and version of the Floxy API.                                                                                           |
| `get_floxy_docs`       | The official Floxy reference text: proxy hosts, ports, targeting options, error codes.                                         |

Notes:

- Warnings are raised for active plans with less than 10% bandwidth left or less than 3 days until expiry.
- The Floxy API only exposes the initial order of each plan, so `get_spending_summary` does not count renewals and top-ups.
- The Floxy scraper endpoints (`/scrapers/*`) are not wrapped: they consume a paid request quota.

## Stack

- [Hono](https://hono.dev) with [`@hono/mcp`](https://github.com/honojs/middleware/tree/main/packages/mcp) for the Streamable HTTP transport
- [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) and [zod](https://zod.dev)
- Cloudflare Workers, stateless: no Durable Objects, KV or sessions

## Configuration

The worker needs two secrets:

| Secret           | Purpose                                                                            |
| ---------------- | ---------------------------------------------------------------------------------- |
| `FLOXY_API_KEY`  | Your Floxy API key, from [panel.floxy.io](https://panel.floxy.io) -> API.          |
| `MCP_AUTH_TOKEN` | Bearer token that MCP clients must send. Generate one with `openssl rand -hex 32`. |

The `/mcp` endpoint fails closed: it answers `503` until both secrets are set and `401` without the right token. Keep the token private, since it gives access to your proxy credentials.

## Development

The dev shell (Node.js, pnpm, Biome) comes from `flake.nix`; `direnv allow` loads it, or use `nix develop`.

```sh
pnpm install
cp .dev.vars.example .dev.vars   # then fill in both secrets
pnpm dev                         # http://localhost:8787/mcp
pnpm test
pnpm typecheck
pnpm lint                        # `pnpm format` to fix
```

## Deployment

```sh
pnpm run deploy
pnpm exec wrangler secret bulk .dev.vars
```

If your Cloudflare login has several accounts, set `CLOUDFLARE_ACCOUNT_ID` first (a gitignored `.env` file works).

## Connecting a client

The endpoint is `https://floxy-mcp.<your-subdomain>.workers.dev/mcp`, using the Streamable HTTP transport and an `Authorization: Bearer <MCP_AUTH_TOKEN>` header.

Claude Code:

```sh
claude mcp add --transport http floxy https://floxy-mcp.<your-subdomain>.workers.dev/mcp \
  --header "Authorization: Bearer <MCP_AUTH_TOKEN>"
```

Generic `mcp.json`:

```json
{
	"mcpServers": {
		"floxy": {
			"type": "http",
			"url": "https://floxy-mcp.<your-subdomain>.workers.dev/mcp",
			"headers": { "Authorization": "Bearer <MCP_AUTH_TOKEN>" }
		}
	}
}
```

## License

MIT
