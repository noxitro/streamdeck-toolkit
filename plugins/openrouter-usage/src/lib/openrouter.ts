/** What one API key reports about its own spend, from `GET /api/v1/key`. Amounts are in credits (USD). */
export type KeyUsage = {
	/** Credit cap for the key, or null when it has none. */
	limit: number | null;
	/** Credit left under the cap (for the current period when the cap resets), or null when there is no cap. */
	limitRemaining: number | null;
	/** How often the cap resets ("daily" / "weekly" / "monthly"), or null when it never does. */
	limitReset: string | null;
	/** All-time spend. */
	usage: number;
	/** Spend in the current UTC day / week (from Monday) / month. */
	usageDaily: number;
	usageWeekly: number;
	usageMonthly: number;
};

export type FetchResult = { ok: true; data: KeyUsage } | { ok: false; error: string };

export const KEY_URL = "https://openrouter.ai/api/v1/key";
const TIMEOUT_MS = 15_000;

/**
 * Reads the key's own usage. Works with an ordinary inference key; the account-wide
 * `/api/v1/credits` endpoint is not used because it needs a management key.
 * `error` is the HTTP status ("401"), "NET" for network failures or "DATA" for an unexpected body.
 */
export async function fetchKeyUsage(apiKey: string): Promise<FetchResult> {
	let res: Response;
	try {
		res = await fetch(KEY_URL, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch {
		return { ok: false, error: "NET" };
	}
	if (!res.ok) return { ok: false, error: String(res.status) };
	try {
		const data = parseKeyUsage(await res.json());
		return data ? { ok: true, data } : { ok: false, error: "DATA" };
	} catch {
		return { ok: false, error: "DATA" };
	}
}

export function parseKeyUsage(body: unknown): KeyUsage | undefined {
	const d = (body as { data?: Record<string, unknown> } | null)?.data;
	if (!d || typeof d !== "object") return undefined;
	const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
	const usage = num(d.usage);
	if (usage === null) return undefined;
	const limit = num(d.limit);
	// Older replies may lack limit_remaining; fall back to cap − all-time spend.
	const limitRemaining = limit === null ? null : (num(d.limit_remaining) ?? Math.max(0, limit - usage));
	return {
		limit,
		limitRemaining,
		limitReset: typeof d.limit_reset === "string" && d.limit_reset ? d.limit_reset : null,
		usage,
		usageDaily: num(d.usage_daily) ?? 0,
		usageWeekly: num(d.usage_weekly) ?? 0,
		usageMonthly: num(d.usage_monthly) ?? 0
	};
}
