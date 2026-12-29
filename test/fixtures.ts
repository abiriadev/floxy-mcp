/** Fake Floxy API used by the tests. All ids and credentials are made up. */

export const ACTIVE_ID = "11111111-1111-4111-8111-111111111111";
export const ISP_ID = "22222222-2222-4222-8222-222222222222";
export const ENDED_ID = "33333333-3333-4333-8333-333333333333";

const routes: Record<string, { status?: number; body: unknown }> = {
	"/balance": { body: { balance: 12.5 } },
	"/health": { body: { status: "ok", timestamp: "2026-12-01T00:00:00.000Z" } },
	"/version": { body: { environment: "production", version: "0.0.1" } },
	"/plans/summary": {
		body: {
			total_plans: 3,
			active_plans: 2,
			expired_plans: 1,
			by_type: {
				RESIDENTIAL_BANDWIDTH: { active: 1, expired: 0 },
				ISP: { active: 1, expired: 0 },
				SHARED_DATACENTER: { active: 0, expired: 1 },
			},
			active: [
				{
					id: ACTIVE_ID,
					nickname: "",
					type: "RESIDENTIAL_BANDWIDTH",
					billing: "bandwidth",
					expires_at: null,
					created_at: "2026-09-23T19:35:27.624Z",
				},
				{
					id: ISP_ID,
					nickname: "static",
					type: "ISP",
					billing: "time",
					expires_at: "2026-12-02T00:00:00.000Z",
					created_at: "2026-11-02T00:00:00.000Z",
				},
			],
		},
	},
	"/plans/all": {
		body: [
			{
				id: ACTIVE_ID,
				type: "RESIDENTIAL_BANDWIDTH",
				metadata: {
					product_name: "Residential Bandwidth 2GB",
					subtotal_amount: "10",
					discount_amount: "0",
					coupon_code: "",
					payment_method: "STRIPE",
					auto_renew: false,
					bandwidth: 2,
					order_id: "order-1",
					gaClientId: "analytics-noise",
					stripeCompletionClaimSessionId: "payment-noise",
				},
				created_at: "2026-09-23T19:35:27.624Z",
				updated_at: "2026-10-23T02:25:26.483Z",
			},
			{
				id: ISP_ID,
				type: "ISP",
				metadata: {
					product_name: "Static ISP 10 IPs for 1 MONTH",
					subtotal_amount: "30",
					discount_amount: "5",
					payment_method: "CRYPTO",
					auto_renew: true,
					ip: 10,
					region: "jpn",
				},
				created_at: "2026-11-02T00:00:00.000Z",
				updated_at: "2026-11-02T00:00:00.000Z",
			},
			{
				id: ENDED_ID,
				type: "SHARED_DATACENTER",
				metadata: {
					product_name: "Shared Datacenter 1 DAY",
					subtotal_amount: "2.38",
					payment_method: "STRIPE",
				},
				created_at: "2026-03-28T20:05:13.590Z",
				updated_at: "2026-03-29T20:05:13.590Z",
			},
		],
	},
	[`/plans/usage/${ACTIVE_ID}`]: {
		body: {
			id: ACTIVE_ID,
			nickname: "",
			type: "RESIDENTIAL_BANDWIDTH",
			billing: "bandwidth",
			status: "active",
			total_bandwidth: 20,
			used_bandwidth: 18.5,
			remaining_bandwidth: 1.5,
			expires_at: null,
		},
	},
	[`/plans/usage/${ISP_ID}`]: {
		body: {
			id: ISP_ID,
			nickname: "static",
			type: "ISP",
			billing: "time",
			status: "active",
			total_bandwidth: null,
			used_bandwidth: null,
			remaining_bandwidth: null,
			expires_at: "2026-12-02T00:00:00.000Z",
		},
	},
	[`/plans/get/${ACTIVE_ID}`]: {
		body: {
			id: ACTIVE_ID,
			nickname: "",
			type: "RESIDENTIAL_BANDWIDTH",
			authorization: { username: "fakeuser", password: "fakepass" },
			total_bandwidth: 20,
			used_bandwidth: 18.5,
			expires_at: null,
		},
	},
	[`/plans/get/${ISP_ID}`]: {
		body: {
			id: ISP_ID,
			nickname: "static",
			type: "ISP",
			proxies: ["192.0.2.1:11000:fakeuser:fakepass", "192.0.2.2:11000:fakeuser:fakepass"],
			expires_at: "2026-12-02T00:00:00.000Z",
		},
	},
	[`/plans/get/${ENDED_ID}`]: {
		status: 410,
		body: { message: "This plan has ended and can no longer be read.", error: "Gone", statusCode: 410 },
	},
};

export const API_KEY = "test-api-key";

/** A `fetch` stand-in that serves the routes above and rejects a wrong API key. */
export const fakeFetch: typeof fetch = async (input, init) => {
	const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
	if (url.hostname === "docs.floxy.io") return new Response("# Floxy docs", { status: 200 });
	if (new Headers(init?.headers).get("X-API-Key") !== API_KEY) {
		return Response.json({ message: "Unauthorized", statusCode: 401 }, { status: 401 });
	}
	const route = routes[url.pathname];
	if (!route) return Response.json({ message: `Cannot GET ${url.pathname}`, statusCode: 404 }, { status: 404 });
	return Response.json(route.body, { status: route.status ?? 200 });
};
