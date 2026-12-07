import type { KeyUsage } from "./openrouter";

/** Credits are USD: "$0", "<$0.01", "$4.21", "$1,234". No cap → "∞". */
export function money(v: number | null): string {
	if (v === null) return "∞";
	if (v <= 0) return "$0";
	if (v < 0.01) return "<$0.01";
	if (v < 100) return `$${v.toFixed(2)}`;
	return `$${Math.round(v).toLocaleString("en-US")}`;
}

/** Share of the cap spent in the current period, or "-" without a cap. */
export function percentUsed(u: KeyUsage): string {
	if (u.limit === null || u.limit <= 0 || u.limitRemaining === null) return "-";
	return String(Math.max(0, Math.round(((u.limit - u.limitRemaining) / u.limit) * 100)));
}

/**
 * Template variables for a key's title. `reset` is the already-translated reset period.
 * Kept in one place so the settings page, README and E2E list the same names.
 */
export function usageVars(label: string, u: KeyUsage, reset: string): Record<string, string> {
	return {
		label,
		rem: money(u.limitRemaining),
		lim: money(u.limit),
		pct: percentUsed(u),
		used: money(u.usage),
		day: money(u.usageDaily),
		week: money(u.usageWeekly),
		month: money(u.usageMonthly),
		reset
	};
}

/**
 * Fills `{{name}}` placeholders; unknown names stay as written. Lines left empty
 * (e.g. `{{label}}` with no label) are dropped so the rest stays centred on the key.
 */
export function fill(template: string, vars: Record<string, string>): string {
	const text = template.replace(/\{\{(\w+)\}\}/g, (m, name: string) => (name in vars ? vars[name] : m));
	return text
		.split(/\r?\n/)
		.filter((line) => line.trim() !== "")
		.join("\n");
}
