import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type FloxyClient, FloxyError, type PlanUsage } from "./floxy.js";
import {
	describePlan,
	describePurchase,
	describeUsage,
	type PurchaseView,
	summarizeSpending,
	type UsageView,
} from "./format.js";

/** Upper bound of per-plan usage lookups in one tool call (Floxy allows 100 requests / 60 s). */
const MAX_USAGE_LOOKUPS = 25;

const READ_ONLY = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: true,
} as const;

const planId = z.string().uuid().describe("Plan id (UUID), as returned by list_plans or get_account_overview");

function ok(data: unknown): CallToolResult {
	return {
		content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
	};
}

function fail(error: unknown): CallToolResult {
	const message = error instanceof FloxyError ? error.message : `Unexpected error: ${String(error)}`;
	return { isError: true, content: [{ type: "text", text: message }] };
}

/** Runs a tool body and reports upstream failures as tool errors instead of protocol errors. */
async function run(body: () => Promise<unknown>): Promise<CallToolResult> {
	try {
		return ok(await body());
	} catch (error) {
		return fail(error);
	}
}

type UsageResult = UsageView | { id: string; error: string };

async function usageOf(client: FloxyClient, id: string, now: Date): Promise<UsageResult> {
	try {
		const usage: PlanUsage = await client.planUsage(id);
		return describeUsage(usage, now);
	} catch (error) {
		return { id, error: error instanceof Error ? error.message : String(error) };
	}
}

export function registerTools(server: McpServer, client: FloxyClient): void {
	server.registerTool(
		"get_account_overview",
		{
			title: "Account overview",
			description:
				"One-call dashboard of the Floxy account: wallet balance, plan counts by type, and for every " +
				"active plan its usage (total / used / remaining GB, percent used), expiry and warnings " +
				"(low bandwidth, expiring soon). Start here for questions like 'how much bandwidth is left?'.",
			inputSchema: {},
			annotations: READ_ONLY,
		},
		() =>
			run(async () => {
				const now = new Date();
				const [balance, summary] = await Promise.all([client.balance(), client.plansSummary()]);
				const active = summary.active.slice(0, MAX_USAGE_LOOKUPS);
				const usage = await Promise.all(active.map((plan) => usageOf(client, plan.id, now)));
				const created = new Map(summary.active.map((plan) => [plan.id, plan.created_at]));

				const plans = usage.map((entry) => ({ ...entry, created_at: created.get(entry.id) ?? null }));
				const bandwidth = usage.filter(
					(entry): entry is UsageView => "billing" in entry && entry.total_gb != null,
				);
				const sum = (pick: (entry: UsageView) => number | null) =>
					Math.round(bandwidth.reduce((total, entry) => total + (pick(entry) ?? 0), 0) * 1000) / 1000;

				return {
					checked_at: now.toISOString(),
					balance_usd: balance.balance,
					plans: {
						total: summary.total_plans,
						active: summary.active_plans,
						expired: summary.expired_plans,
						by_type: summary.by_type,
					},
					bandwidth_totals:
						bandwidth.length === 0
							? null
							: {
									plans: bandwidth.length,
									total_gb: sum((entry) => entry.total_gb),
									used_gb: sum((entry) => entry.used_gb),
									remaining_gb: sum((entry) => entry.remaining_gb),
								},
					warnings: usage.flatMap((entry) =>
						"warnings" in entry
							? entry.warnings.map((warning) => `${entry.type} ${entry.id}: ${warning}`)
							: [],
					),
					active_plans: plans,
					...(summary.active.length > active.length
						? {
								note: `usage shown for the first ${active.length} of ${summary.active.length} active plans`,
							}
						: {}),
				};
			}),
	);

	server.registerTool(
		"get_balance",
		{
			title: "Wallet balance",
			description: "Current Floxy wallet balance in USD (the prepaid credit used for API purchases).",
			inputSchema: {},
			annotations: READ_ONLY,
		},
		() => run(async () => ({ balance_usd: (await client.balance()).balance })),
	);

	server.registerTool(
		"get_plans_summary",
		{
			title: "Plans summary",
			description:
				"Counts of active and expired plans by type, plus the list of active plans (id, nickname, type, " +
				"billing mode, expiry). Fast and safe to poll: it does not query the upstream proxy provider. " +
				"It has no usage numbers, use get_account_overview or get_plan_usage for those.",
			inputSchema: {},
			annotations: READ_ONLY,
		},
		() => run(() => client.plansSummary()),
	);

	server.registerTool(
		"list_plans",
		{
			title: "List plans",
			description:
				"Every plan ever purchased on the account, newest first, with its status and purchase facts " +
				"(product name, price, payment method, auto-renew, recurring top-up, purchased bandwidth, IP count, " +
				"region). The purchased bandwidth is the original order only; current totals come from usage. " +
				"Filter by status or plan type. Set include_usage to also fetch live usage and expiry per plan.",
			inputSchema: {
				status: z.enum(["all", "active", "expired"]).default("all").describe("Filter by plan status"),
				type: z
					.string()
					.optional()
					.describe(
						"Filter by plan type, case-insensitive, for example RESIDENTIAL_BANDWIDTH, " +
							"RESIDENTIAL_UNLIMITED, MOBILE, ISP, IPV6_BANDWIDTH, SHARED_DATACENTER, DEDICATED_DATACENTER",
					),
				include_usage: z
					.boolean()
					.default(false)
					.describe(
						`Also fetch usage and expiry for each returned plan (at most ${MAX_USAGE_LOOKUPS} plans)`,
					),
				limit: z.number().int().min(1).max(200).default(50).describe("Maximum number of plans to return"),
			},
			annotations: READ_ONLY,
		},
		({ status, type, include_usage, limit }) =>
			run(async () => {
				const now = new Date();
				const [all, summary] = await Promise.all([client.plansAll(), client.plansSummary()]);
				const activeById = new Map(summary.active.map((plan) => [plan.id, plan]));
				const wanted = type?.trim().toUpperCase();

				const matching = all
					.map((record) => {
						const active = activeById.get(record.id);
						return {
							...describePurchase(record),
							status: active ? "active" : "expired",
							nickname: active?.nickname || null,
						};
					})
					.filter((plan) => status === "all" || plan.status === status)
					.filter((plan) => !wanted || plan.type === wanted)
					.sort((a, b) => b.created_at.localeCompare(a.created_at));

				const page = matching.slice(0, limit);
				const withUsage = include_usage ? page.slice(0, MAX_USAGE_LOOKUPS) : [];
				const usage = await Promise.all(withUsage.map((plan) => usageOf(client, plan.id, now)));
				const usageById = new Map(usage.map((entry) => [entry.id, entry]));

				return {
					total_matching: matching.length,
					returned: page.length,
					plans: page.map((plan) => {
						const entry = usageById.get(plan.id);
						return entry ? { ...plan, usage: entry } : plan;
					}),
					...(include_usage && page.length > withUsage.length
						? { note: `usage fetched for the first ${withUsage.length} plans only` }
						: {}),
				};
			}),
	);

	server.registerTool(
		"get_plan_usage",
		{
			title: "Plan usage",
			description:
				"Usage of one plan: status (active / expired), billing mode, total / used / remaining bandwidth " +
				"in GB with percent used, and expiry with days left. Bandwidth-billed plans report live numbers " +
				"(cached up to 5 minutes upstream); time-billed plans have unlimited traffic, so only expiry matters.",
			inputSchema: { plan_id: planId },
			annotations: READ_ONLY,
		},
		({ plan_id }) => run(async () => describeUsage(await client.planUsage(plan_id))),
	);

	server.registerTool(
		"get_plan",
		{
			title: "Plan details",
			description:
				"Details of one plan: type, nickname, bandwidth, expiry and its proxy credentials (username and " +
				"password, or the list of static proxies for ISP plans). Passwords are masked unless " +
				"include_credentials is true. Plans that have ended can no longer be read (HTTP 410).",
			inputSchema: {
				plan_id: planId,
				include_credentials: z
					.boolean()
					.default(false)
					.describe(
						"Return proxy passwords in clear text. Only set this when the user asks for credentials.",
					),
			},
			annotations: READ_ONLY,
		},
		({ plan_id, include_credentials }) =>
			run(async () => describePlan(await client.plan(plan_id), include_credentials)),
	);

	server.registerTool(
		"get_spending_summary",
		{
			title: "Spending summary",
			description:
				"Purchase history totals derived from all plans: number of purchases, subtotal and discounts in " +
				"USD, grouped by plan type, month, year or payment method. Optionally limited to a date range. " +
				"The Floxy API only exposes the initial order of each plan, so renewals and top-ups are not counted.",
			inputSchema: {
				group_by: z.enum(["type", "month", "year", "payment_method"]).default("month").describe("Grouping key"),
				since: z.string().optional().describe("Only purchases at or after this ISO 8601 date, e.g. 2026-01-01"),
				until: z.string().optional().describe("Only purchases before this ISO 8601 date"),
			},
			annotations: READ_ONLY,
		},
		({ group_by, since, until }) =>
			run(async () => {
				const from = since ? Date.parse(since) : Number.NEGATIVE_INFINITY;
				const to = until ? Date.parse(until) : Number.POSITIVE_INFINITY;
				if (Number.isNaN(from) || Number.isNaN(to)) {
					throw new FloxyError(400, "get_spending_summary", "since / until must be ISO 8601 dates");
				}
				const purchases: PurchaseView[] = (await client.plansAll()).map(describePurchase).filter((purchase) => {
					const created = Date.parse(purchase.created_at);
					return created >= from && created < to;
				});
				const groups = summarizeSpending(purchases, group_by);
				const total = (pick: (group: (typeof groups)[number]) => number) =>
					Math.round(groups.reduce((sum, group) => sum + pick(group), 0) * 100) / 100;
				return {
					purchases: purchases.length,
					subtotal_usd: total((group) => group.subtotal_usd),
					discount_usd: total((group) => group.discount_usd),
					first_purchase: purchases.map((purchase) => purchase.created_at).sort()[0] ?? null,
					last_purchase:
						purchases
							.map((purchase) => purchase.created_at)
							.sort()
							.at(-1) ?? null,
					group_by,
					groups,
				};
			}),
	);

	server.registerTool(
		"get_api_status",
		{
			title: "Floxy API status",
			description:
				"Health and version of the Floxy API itself. Use it to tell an outage apart from an account issue.",
			inputSchema: {},
			annotations: READ_ONLY,
		},
		() =>
			run(async () => {
				const [health, version] = await Promise.all([client.health(), client.version()]);
				return { ...health, ...version };
			}),
	);

	server.registerTool(
		"get_floxy_docs",
		{
			title: "Floxy reference docs",
			description:
				"The official Floxy reference text, fetched live: proxy hosts and ports per proxy type, proxy " +
				"string formats, country / state / session targeting, TTL units, API error codes and common fixes. " +
				"Use it to explain how to build a proxy string from the credentials of a plan.",
			inputSchema: {},
			annotations: READ_ONLY,
		},
		() => run(() => client.docs()),
	);
}
