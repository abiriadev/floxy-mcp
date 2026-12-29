import { StreamableHTTPTransport } from "@hono/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import pkg from "../package.json";
import { FloxyClient } from "./floxy.js";
import { registerTools } from "./tools.js";

export interface Env {
	/** Floxy API key (panel.floxy.io -> API). Set with `wrangler secret put FLOXY_API_KEY`. */
	FLOXY_API_KEY?: string;
	/** Bearer token clients must present to use this server. Set with `wrangler secret put MCP_AUTH_TOKEN`. */
	MCP_AUTH_TOKEN?: string;
}

const INSTRUCTIONS =
	"Read-only access to a Floxy (floxy.io) proxy account: wallet balance, plans, bandwidth usage, expiry, " +
	"purchase history and proxy credentials. Start with get_account_overview. Bandwidth is in GB and money in USD. " +
	"Proxy passwords are masked unless a tool is explicitly asked to include credentials.";

export function createMcpServer(client: FloxyClient): McpServer {
	const server = new McpServer({ name: pkg.name, version: pkg.version }, { instructions: INSTRUCTIONS });
	registerTools(server, client);
	return server;
}

const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) =>
	c.json({
		name: pkg.name,
		version: pkg.version,
		description: pkg.description,
		mcp_endpoint: "/mcp",
		transport: "streamable-http",
		auth: "Authorization: Bearer <MCP_AUTH_TOKEN>",
	}),
);

app.get("/health", (c) => c.json({ status: "ok" }));

app.use("/mcp", async (c, next) => {
	// Fail closed: without both secrets the endpoint must not serve anything.
	if (!c.env.MCP_AUTH_TOKEN || !c.env.FLOXY_API_KEY) {
		return c.json({ error: "server is not configured: set the FLOXY_API_KEY and MCP_AUTH_TOKEN secrets" }, 503);
	}
	return bearerAuth<{ Bindings: Env }>({ token: c.env.MCP_AUTH_TOKEN })(c, next);
});

app.all("/mcp", async (c) => {
	// Stateless: every request gets its own server and transport, so no session
	// storage (Durable Objects, KV) is needed.
	const server = createMcpServer(new FloxyClient(c.env.FLOXY_API_KEY as string));
	const transport = new StreamableHTTPTransport();
	await server.connect(transport);
	return transport.handleRequest(c);
});

export default app;
