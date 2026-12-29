import { describe, expect, it } from "vitest";
import type { PlanUsage } from "../src/floxy.js";
import { describePlan, describePurchase, describeUsage, maskProxyString, summarizeSpending } from "../src/format.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");

const usage = (over: Partial<PlanUsage>): PlanUsage => ({
	id: "id",
	nickname: "",
	type: "RESIDENTIAL_BANDWIDTH",
	billing: "bandwidth",
	status: "active",
	total_bandwidth: 20,
	used_bandwidth: 5,
	remaining_bandwidth: 15,
	expires_at: null,
	...over,
});

describe("describeUsage", () => {
	it("derives percent used and has no warnings for a healthy plan", () => {
		const view = describeUsage(usage({}), NOW);
		expect(view).toMatchObject({ used_percent: 25, remaining_gb: 15, expires_in_days: null, warnings: [] });
		expect(view.nickname).toBeNull();
	});

	it("warns when bandwidth runs low or is exhausted", () => {
		expect(describeUsage(usage({ used_bandwidth: 18.5, remaining_bandwidth: 1.5 }), NOW).warnings).toEqual([
			"low bandwidth: 1.5 GB of 20 GB left",
		]);
		expect(describeUsage(usage({ used_bandwidth: 20, remaining_bandwidth: 0 }), NOW).warnings).toEqual([
			"bandwidth exhausted",
		]);
	});

	it("computes days left and warns when an active plan expires soon", () => {
		const view = describeUsage(
			usage({
				billing: "time",
				total_bandwidth: null,
				used_bandwidth: null,
				remaining_bandwidth: null,
				expires_at: "2026-12-02T12:00:00.000Z",
			}),
			NOW,
		);
		expect(view.expires_in_days).toBe(1.5);
		expect(view.used_percent).toBeNull();
		expect(view.warnings).toEqual(["expires in 1.5 days"]);
	});

	it("does not warn about expired plans", () => {
		const view = describeUsage(usage({ status: "expired", expires_at: "2026-11-01T00:00:00.000Z" }), NOW);
		expect(view.expires_in_days).toBe(-30);
		expect(view.warnings).toEqual([]);
	});
});

describe("describePurchase", () => {
	it("keeps purchase facts and drops tracking metadata", () => {
		const view = describePurchase({
			id: "id",
			type: "DEDICATED_DATACENTER",
			metadata: {
				product_name: "Dedicated Datacenter 250 GB 100 IPs",
				subtotal_amount: "4.99",
				discount_amount: "0",
				coupon_code: "",
				payment_method: "STRIPE",
				auto_renew: false,
				bandwidth: 250,
				num_ips: 100,
				country_proxies: { US: 20 },
				gaClientId: "noise",
			},
			created_at: "2026-08-24T04:01:20.097Z",
			updated_at: "2026-09-23T12:00:00.671Z",
		});
		expect(view).toMatchObject({
			subtotal_usd: 4.99,
			discount_usd: 0,
			coupon_code: null,
			purchased_bandwidth_gb: 250,
			ip_count: 100,
			country_proxies: { US: 20 },
		});
		expect(JSON.stringify(view)).not.toContain("noise");
	});

	it("tolerates missing metadata", () => {
		const view = describePurchase({ id: "id", type: "ISP", metadata: null, created_at: "a", updated_at: "b" });
		expect(view.subtotal_usd).toBeNull();
		expect(view.product_name).toBeNull();
	});
});

describe("credential masking", () => {
	it("masks both proxy string formats", () => {
		expect(maskProxyString("192.0.2.1:11000:user:pass")).toBe("192.0.2.1:11000:user:***");
		expect(maskProxyString("user:pass@host.example:1337")).toBe("user:***@host.example:1337");
		expect(maskProxyString("socks5://user:pass@host.example:1337")).toBe("socks5://user:***@host.example:1337");
		expect(maskProxyString("host.example:1337")).toBe("host.example:1337");
	});

	it("masks plan credentials unless asked to reveal them", () => {
		const plan = {
			id: "id",
			nickname: null,
			type: "ISP",
			authorization: { username: "user", password: "pass" },
			proxies: ["192.0.2.1:11000:user:pass"],
			expires_at: null,
		};
		const masked = describePlan(plan, false);
		expect(JSON.stringify(masked)).not.toContain('pass"');
		expect(masked.authorization).toEqual({ username: "user", password: "***" });
		expect(masked.credentials_masked).toBe(true);
		expect(describePlan(plan, true).authorization?.password).toBe("pass");
		expect(plan.authorization.password).toBe("pass");
	});
});

describe("summarizeSpending", () => {
	const purchase = (type: string, created_at: string, subtotal: number, method = "STRIPE") => ({
		...describePurchase({ id: created_at, type, metadata: null, created_at, updated_at: created_at }),
		subtotal_usd: subtotal,
		payment_method: method,
	});
	const purchases = [
		purchase("ISP", "2026-02-18T00:00:00.000Z", 30),
		purchase("ISP", "2026-02-19T00:00:00.000Z", 30.1),
		purchase("RESIDENTIAL_BANDWIDTH", "2026-09-23T00:00:00.000Z", 10, "CRYPTO"),
	];

	it("groups by month, newest first", () => {
		expect(summarizeSpending(purchases, "month")).toEqual([
			{ key: "2026-09", purchases: 1, subtotal_usd: 10, discount_usd: 0 },
			{ key: "2026-02", purchases: 2, subtotal_usd: 60.1, discount_usd: 0 },
		]);
	});

	it("groups by type and payment method, largest first", () => {
		expect(summarizeSpending(purchases, "type").map((group) => group.key)).toEqual([
			"ISP",
			"RESIDENTIAL_BANDWIDTH",
		]);
		expect(summarizeSpending(purchases, "payment_method").map((group) => group.key)).toEqual(["STRIPE", "CRYPTO"]);
	});
});
