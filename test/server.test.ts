import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app, { type Env } from "../src/index.js";
import { ACTIVE_ID, API_KEY, ENDED_ID, fakeFetch, ISP_ID } from "./fixtures.js";

const TOKEN = "test-mcp-token";
const ENV: Env = { FLOXY_API_KEY: API_KEY, MCP_AUTH_TOKEN: TOKEN };

/** Sends one JSON-RPC request to /mcp and returns the JSON-RPC response. */
async function rpc(method: string, params: unknown = {}, env: Env = ENV, token: string | null = TOKEN) {
	const response = await app.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				...(token ? { Authorization: `Bearer ${token}` } : {}),
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		},
		env,
	);
	const text = await response.text();
	const payload = response.headers.get("content-type")?.includes("text/event-stream")
		? text
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).trim())
				.join("")
		: text;
	let body: any = null;
	try {
		body = JSON.parse(payload);
	} catch {
		body = payload;
	}
	return { status: response.status, body };
}

/** Calls a tool and returns its parsed JSON (or raw text) result. */
async function call(name: string, args: Record<string, unknown> = {}) {
	const { status, body } = await rpc("tools/call", { name, arguments: args });
	expect(status).toBe(200);
	const text: string = body.result.content[0].text;
	let data: any = text;
	try {
		data = JSON.parse(text);
	} catch {}
	return { isError: body.result.isError === true, data, text };
}

beforeEach(() => {
	vi.stubGlobal("fetch", fakeFetch);
	vi.useFakeTimers({ now: new Date("2026-12-01T00:00:00.000Z"), toFake: ["Date"] });
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("http surface", () => {
	it("serves public info without leaking secrets", async () => {
		const response = await app.request("/", {}, ENV);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toContain("floxy-mcp");
		expect(text).not.toContain(API_KEY);
		expect(text).not.toContain(TOKEN);
	});

	it("rejects a missing or wrong bearer token", async () => {
		expect((await rpc("tools/list", {}, ENV, null)).status).toBe(401);
		expect((await rpc("tools/list", {}, ENV, "wrong")).status).toBe(401);
	});

	it("fails closed when secrets are not configured", async () => {
		expect((await rpc("tools/list", {}, { FLOXY_API_KEY: API_KEY })).status).toBe(503);
		expect((await rpc("tools/list", {}, { MCP_AUTH_TOKEN: TOKEN })).status).toBe(503);
		expect((await rpc("tools/list", {}, { FLOXY_API_KEY: API_KEY, MCP_AUTH_TOKEN: "" }, "")).status).toBe(503);
	});
});

describe("mcp protocol", () => {
	it("initializes", async () => {
		const { status, body } = await rpc("initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "test", version: "0" },
		});
		expect(status).toBe(200);
		expect(body.result.serverInfo.name).toBe("floxy-mcp");
		expect(body.result.capabilities.tools).toBeDefined();
	});

	it("lists only read-only tools", async () => {
		const { body } = await rpc("tools/list");
		const tools: any[] = body.result.tools;
		expect(tools.map((tool) => tool.name).sort()).toEqual([
			"get_account_overview",
			"get_api_status",
			"get_balance",
			"get_floxy_docs",
			"get_plan",
			"get_plan_usage",
			"get_plans_summary",
			"get_spending_summary",
			"list_plans",
		]);
		for (const tool of tools) expect(tool.annotations.readOnlyHint).toBe(true);
	});
});

describe("tools", () => {
	it("get_account_overview combines balance, counts, usage and warnings", async () => {
		const { data } = await call("get_account_overview");
		expect(data.balance_usd).toBe(12.5);
		expect(data.plans).toMatchObject({ total: 3, active: 2, expired: 1 });
		expect(data.bandwidth_totals).toEqual({ plans: 1, total_gb: 20, used_gb: 18.5, remaining_gb: 1.5 });
		expect(data.active_plans).toHaveLength(2);
		expect(data.active_plans[0]).toMatchObject({ id: ACTIVE_ID, used_percent: 92.5 });
		expect(data.warnings).toEqual([
			`RESIDENTIAL_BANDWIDTH ${ACTIVE_ID}: low bandwidth: 1.5 GB of 20 GB left`,
			`ISP ${ISP_ID}: expires in 1 days`,
		]);
	});

	it("get_balance and get_plans_summary pass data through", async () => {
		expect((await call("get_balance")).data).toEqual({ balance_usd: 12.5 });
		expect((await call("get_plans_summary")).data.active_plans).toBe(2);
	});

	it("list_plans marks status, filters and strips tracking metadata", async () => {
		const all = await call("list_plans");
		expect(all.data.total_matching).toBe(3);
		expect(all.data.plans.map((plan: any) => plan.status)).toEqual(["active", "active", "expired"]);
		expect(all.text).not.toContain("noise");

		const expired = await call("list_plans", { status: "expired" });
		expect(expired.data.plans.map((plan: any) => plan.id)).toEqual([ENDED_ID]);

		const isp = await call("list_plans", { type: "isp", include_usage: true });
		expect(isp.data.plans).toHaveLength(1);
		expect(isp.data.plans[0]).toMatchObject({ ip_count: 10, region: "jpn", usage: { expires_in_days: 1 } });
	});

	it("get_plan_usage reports usage and rejects malformed ids", async () => {
		expect((await call("get_plan_usage", { plan_id: ACTIVE_ID })).data).toMatchObject({ remaining_gb: 1.5 });
		const { body } = await rpc("tools/call", { name: "get_plan_usage", arguments: { plan_id: "nope" } });
		expect(body.error ?? body.result.isError).toBeTruthy();
	});

	it("get_plan masks credentials by default", async () => {
		const masked = await call("get_plan", { plan_id: ISP_ID });
		expect(masked.text).not.toContain("fakepass");
		expect(masked.data.proxies[0]).toBe("192.0.2.1:11000:fakeuser:***");

		const revealed = await call("get_plan", { plan_id: ACTIVE_ID, include_credentials: true });
		expect(revealed.data.authorization.password).toBe("fakepass");
	});

	it("reports upstream errors as tool errors with a hint", async () => {
		const ended = await call("get_plan", { plan_id: ENDED_ID });
		expect(ended.isError).toBe(true);
		expect(ended.text).toContain("HTTP 410");
		expect(ended.text).toContain("usage and status are still available");
	});

	it("does not leak the API key when Floxy rejects it", async () => {
		const response = await rpc(
			"tools/call",
			{ name: "get_balance", arguments: {} },
			{ ...ENV, FLOXY_API_KEY: "bad-key" },
		);
		expect(response.body.result.isError).toBe(true);
		expect(JSON.stringify(response.body)).toContain("HTTP 401");
		expect(JSON.stringify(response.body)).not.toContain("bad-key");
	});

	it("get_spending_summary groups and filters by date", async () => {
		const all = await call("get_spending_summary", { group_by: "type" });
		expect(all.data).toMatchObject({ purchases: 3, subtotal_usd: 42.38, discount_usd: 5 });
		expect(all.data.groups[0]).toEqual({ key: "ISP", purchases: 1, subtotal_usd: 30, discount_usd: 5 });

		const recent = await call("get_spending_summary", { since: "2026-09-01" });
		expect(recent.data.groups.map((group: any) => group.key)).toEqual(["2026-11", "2026-09"]);

		expect((await call("get_spending_summary", { since: "garbage" })).isError).toBe(true);
	});

	it("get_api_status and get_floxy_docs work", async () => {
		expect((await call("get_api_status")).data).toMatchObject({ status: "ok", version: "0.0.1" });
		expect((await call("get_floxy_docs")).text).toBe("# Floxy docs");
	});
});
