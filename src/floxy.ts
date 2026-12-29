/**
 * Minimal client for the read-only part of the Floxy API.
 *
 * Reference: https://docs.floxy.io (base URL https://api.floxy.io, auth through
 * the `X-API-Key` header, rate limit 100 requests / 60 seconds).
 */

export const FLOXY_API_BASE_URL = "https://api.floxy.io";
export const FLOXY_DOCS_URL = "https://docs.floxy.io/llms.txt";

export type Billing = "bandwidth" | "time";
export type PlanStatus = "active" | "expired";

export interface Balance {
	balance: number;
}

export interface ActivePlan {
	id: string;
	nickname: string | null;
	type: string;
	billing: Billing;
	expires_at: string | null;
	created_at: string;
}

export interface PlansSummary {
	total_plans: number;
	active_plans: number;
	expired_plans: number;
	by_type: Record<string, { active: number; expired: number }>;
	active: ActivePlan[];
}

/** Entry of `GET /plans/all`. `metadata` is the raw purchase record. */
export interface PlanRecord {
	id: string;
	type: string;
	metadata: Record<string, unknown> | null;
	created_at: string;
	updated_at: string;
}

/** `GET /plans/get/{id}`. The shape of the credentials depends on the plan type. */
export interface PlanDetails {
	id: string;
	nickname: string | null;
	type: string;
	authorization?: { username?: string; password?: string } | null;
	proxies?: string[] | null;
	total_bandwidth?: number | null;
	used_bandwidth?: number | null;
	expires_at: string | null;
	updated_at?: string;
	created_at?: string;
	[key: string]: unknown;
}

export interface PlanUsage {
	id: string;
	nickname: string | null;
	type: string;
	billing: Billing;
	status: PlanStatus;
	total_bandwidth: number | null;
	used_bandwidth: number | null;
	remaining_bandwidth: number | null;
	expires_at: string | null;
}

export class FloxyError extends Error {
	constructor(
		readonly status: number,
		readonly path: string,
		message: string,
	) {
		super(message);
		this.name = "FloxyError";
	}
}

const STATUS_HINTS: Record<number, string> = {
	400: "bad request: the plan id is malformed, or it is a legacy plan that no longer reports usage",
	401: "the Floxy API key is missing or invalid",
	402: "insufficient balance",
	404: "plan not found, or it belongs to a different account",
	410: "the plan has ended and its details can no longer be read (usage and status are still available)",
	429: "rate limited by Floxy (100 requests / 60 seconds), retry later",
};

export interface FloxyClientOptions {
	baseUrl?: string;
	fetch?: typeof fetch;
}

export class FloxyClient {
	readonly #apiKey: string;
	readonly #baseUrl: string;
	readonly #fetch: typeof fetch;

	constructor(apiKey: string, options: FloxyClientOptions = {}) {
		this.#apiKey = apiKey;
		this.#baseUrl = (options.baseUrl ?? FLOXY_API_BASE_URL).replace(/\/+$/, "");
		// Bind lazily: calling a detached global `fetch` throws on Workers.
		this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
	}

	async #get<T>(path: string): Promise<T> {
		let response: Response;
		try {
			response = await this.#fetch(`${this.#baseUrl}${path}`, {
				method: "GET",
				headers: { "X-API-Key": this.#apiKey, Accept: "application/json" },
			});
		} catch (cause) {
			throw new FloxyError(0, path, `Floxy API is unreachable: ${String(cause)}`);
		}

		const text = await response.text();
		let body: unknown;
		try {
			body = text === "" ? null : JSON.parse(text);
		} catch {
			body = text;
		}

		if (!response.ok) {
			const upstream =
				typeof body === "object" && body !== null && "message" in body
					? String((body as { message: unknown }).message)
					: typeof body === "string"
						? body.slice(0, 200)
						: "";
			const hint = STATUS_HINTS[response.status];
			const parts = [`Floxy API returned HTTP ${response.status} for GET ${path}`];
			if (upstream) parts.push(upstream);
			if (hint) parts.push(`(${hint})`);
			throw new FloxyError(response.status, path, parts.join(": ").replace(": (", " ("));
		}
		return body as T;
	}

	balance(): Promise<Balance> {
		return this.#get("/balance");
	}

	plansSummary(): Promise<PlansSummary> {
		return this.#get("/plans/summary");
	}

	plansAll(): Promise<PlanRecord[]> {
		return this.#get("/plans/all");
	}

	plan(id: string): Promise<PlanDetails> {
		return this.#get(`/plans/get/${encodeURIComponent(id)}`);
	}

	planUsage(id: string): Promise<PlanUsage> {
		return this.#get(`/plans/usage/${encodeURIComponent(id)}`);
	}

	health(): Promise<{ status: string; timestamp: string }> {
		return this.#get("/health");
	}

	version(): Promise<{ environment: string; version: string }> {
		return this.#get("/version");
	}

	/** The official "AI knowledge base" page: proxy hosts, ports, targeting, errors. */
	async docs(): Promise<string> {
		const response = await this.#fetch(FLOXY_DOCS_URL, { headers: { Accept: "text/plain" } });
		if (!response.ok) {
			throw new FloxyError(response.status, FLOXY_DOCS_URL, `Floxy docs returned HTTP ${response.status}`);
		}
		return response.text();
	}
}
