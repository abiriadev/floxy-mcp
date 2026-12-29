/**
 * Pure helpers that turn raw Floxy API payloads into compact, model-friendly
 * objects. Nothing here performs I/O, which keeps it easy to test.
 */

import type { PlanDetails, PlanRecord, PlanUsage } from "./floxy.js";

const MASK = "***";
const DAY_MS = 86_400_000;

/** Remaining bandwidth share below which a plan is reported as running low. */
export const LOW_BANDWIDTH_RATIO = 0.1;
/** Days before expiry from which a plan is reported as expiring soon. */
export const EXPIRING_SOON_DAYS = 3;

function round(value: number, digits = 3): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

function toNumber(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

export interface UsageView {
	id: string;
	nickname: string | null;
	type: string;
	billing: string;
	status: string;
	total_gb: number | null;
	used_gb: number | null;
	remaining_gb: number | null;
	used_percent: number | null;
	expires_at: string | null;
	expires_in_days: number | null;
	warnings: string[];
}

/** Adds derived numbers (percent used, days left) and warnings to a usage record. */
export function describeUsage(usage: PlanUsage, now: Date = new Date()): UsageView {
	const { total_bandwidth: total, used_bandwidth: used, remaining_bandwidth: remaining } = usage;
	const warnings: string[] = [];

	let expiresInDays: number | null = null;
	if (usage.expires_at) {
		const expires = Date.parse(usage.expires_at);
		if (!Number.isNaN(expires)) expiresInDays = round((expires - now.getTime()) / DAY_MS, 2);
	}

	if (usage.status === "active") {
		if (total != null && remaining != null && total > 0) {
			if (remaining <= 0) warnings.push("bandwidth exhausted");
			else if (remaining / total < LOW_BANDWIDTH_RATIO) {
				warnings.push(`low bandwidth: ${round(remaining)} GB of ${round(total)} GB left`);
			}
		}
		if (expiresInDays != null && expiresInDays <= EXPIRING_SOON_DAYS) {
			warnings.push(`expires in ${expiresInDays} days`);
		}
	}

	return {
		id: usage.id,
		nickname: usage.nickname || null,
		type: usage.type,
		billing: usage.billing,
		status: usage.status,
		total_gb: total == null ? null : round(total),
		used_gb: used == null ? null : round(used),
		remaining_gb: remaining == null ? null : round(remaining),
		used_percent: total != null && used != null && total > 0 ? round((used / total) * 100, 1) : null,
		expires_at: usage.expires_at,
		expires_in_days: expiresInDays,
		warnings,
	};
}

export interface PurchaseView {
	id: string;
	type: string;
	product_name: string | null;
	created_at: string;
	updated_at: string;
	subtotal_usd: number | null;
	discount_usd: number | null;
	coupon_code: string | null;
	payment_method: string | null;
	auto_renew: boolean | null;
	/** Bandwidth of the original purchase; top-ups and renewals are not included. */
	purchased_bandwidth_gb: number | null;
	recurring: { gb_amount: number | null; interval: string | null; payment_method: string | null } | null;
	ip_count: number | null;
	region: string | null;
	country_proxies: Record<string, number> | null;
	order_id: string | null;
}

/**
 * Keeps the purchase facts of a `/plans/all` record and drops the rest of its
 * metadata (analytics ids, consent flags, payment session ids).
 */
export function describePurchase(plan: PlanRecord): PurchaseView {
	const meta = plan.metadata ?? {};
	const text = (key: string): string | null => {
		const value = meta[key];
		return typeof value === "string" && value !== "" ? value : null;
	};
	const countries = meta.country_proxies;
	const recurring =
		typeof meta.recurring === "object" && meta.recurring !== null
			? (meta.recurring as Record<string, unknown>)
			: null;

	return {
		id: plan.id,
		type: plan.type,
		product_name: text("product_name"),
		created_at: plan.created_at,
		updated_at: plan.updated_at,
		subtotal_usd: toNumber(meta.subtotal_amount),
		discount_usd: toNumber(meta.discount_amount),
		coupon_code: text("coupon_code"),
		payment_method: text("payment_method"),
		auto_renew: typeof meta.auto_renew === "boolean" ? meta.auto_renew : null,
		purchased_bandwidth_gb: toNumber(meta.bandwidth),
		recurring: recurring && {
			gb_amount: toNumber(recurring.gb_amount),
			interval: typeof recurring.interval_kind === "string" ? recurring.interval_kind : null,
			payment_method: typeof recurring.payment_method === "string" ? recurring.payment_method : null,
		},
		ip_count: toNumber(meta.num_ips) ?? toNumber(meta.ip),
		region: text("region"),
		country_proxies:
			typeof countries === "object" && countries !== null ? (countries as Record<string, number>) : null,
		order_id: text("order_id"),
	};
}

/** Masks the password of a `host:port:user:pass` or `user:pass@host:port` proxy string. */
export function maskProxyString(proxy: string): string {
	const at = proxy.lastIndexOf("@");
	if (at !== -1) {
		const credentials = proxy.slice(0, at);
		const scheme = credentials.indexOf("://");
		const separator = credentials.indexOf(":", scheme === -1 ? 0 : scheme + 3);
		if (separator === -1) return proxy;
		return `${credentials.slice(0, separator)}:${MASK}${proxy.slice(at)}`;
	}
	const parts = proxy.split(":");
	if (parts.length >= 4) return [...parts.slice(0, 3), MASK].join(":");
	return proxy;
}

/** Returns plan details with proxy passwords masked unless `reveal` is set. */
export function describePlan(plan: PlanDetails, reveal: boolean): PlanDetails & { credentials_masked: boolean } {
	if (reveal) return { ...plan, credentials_masked: false };

	const masked: PlanDetails = { ...plan };
	if (plan.authorization) {
		masked.authorization = {
			...plan.authorization,
			...(plan.authorization.password != null ? { password: MASK } : {}),
		};
	}
	if (Array.isArray(plan.proxies)) masked.proxies = plan.proxies.map(maskProxyString);
	return { ...masked, credentials_masked: true };
}

export interface SpendingGroup {
	key: string;
	purchases: number;
	subtotal_usd: number;
	discount_usd: number;
}

export type SpendingGroupBy = "type" | "month" | "year" | "payment_method";

/** Totals purchases by plan type, calendar month/year (UTC) or payment method. */
export function summarizeSpending(purchases: PurchaseView[], groupBy: SpendingGroupBy): SpendingGroup[] {
	const groups = new Map<string, SpendingGroup>();
	for (const purchase of purchases) {
		const key =
			groupBy === "type"
				? purchase.type
				: groupBy === "month"
					? purchase.created_at.slice(0, 7)
					: groupBy === "year"
						? purchase.created_at.slice(0, 4)
						: (purchase.payment_method ?? "unknown");
		const group = groups.get(key) ?? { key, purchases: 0, subtotal_usd: 0, discount_usd: 0 };
		group.purchases += 1;
		group.subtotal_usd = round(group.subtotal_usd + (purchase.subtotal_usd ?? 0), 2);
		group.discount_usd = round(group.discount_usd + (purchase.discount_usd ?? 0), 2);
		groups.set(key, group);
	}
	const sorted = [...groups.values()];
	if (groupBy === "month" || groupBy === "year") sorted.sort((a, b) => b.key.localeCompare(a.key));
	else sorted.sort((a, b) => b.subtotal_usd - a.subtotal_usd);
	return sorted;
}
