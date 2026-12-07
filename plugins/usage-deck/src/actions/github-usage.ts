import { action } from "@elgato/streamdeck";

import type { ActionsPool, GitHubUsage, UsageItem } from "../lib/github";
import type { LoginRequest } from "../lib/login";
import type { FetchError, Snapshot } from "../lib/poller";
import { t } from "../lib/i18n";
import { formatCompact, type KeyFace, levelFor } from "../lib/render";
import { githubLoginFor, githubPoller } from "../lib/sources";
import { UsageAction } from "./usage-action";

type Runner = "all" | "linux" | "windows" | "macos";

type Settings = {
	/** "actions-left": what is left of the month's included Actions compute, in minutes. */
	metric?: "copilot" | "actions" | "actions-left";
	/** Actions: which runner OS to count. Actions left: whose per-minute price turns the dollars left into minutes. */
	runner?: Runner;
	/** Actions left: the included compute in USD, or "auto" to take it from the account's plan. */
	included?: "auto" | "12" | "18" | "300";
	/** Optional monthly allowance; enables the bar and threshold colors. */
	budget?: number | string;
	/** Which amount to show under the quantity when no budget is set. */
	money?: "gross" | "net";
	warnAt?: number | string;
	critAt?: number | string;
};

@action({ UUID: "com.noxitro.usagedeck.github" })
export class GitHubUsageAction extends UsageAction<GitHubUsage, Settings> {
	protected readonly poller = githubPoller;
	protected readonly usageUrl = "https://github.com/settings/billing/usage";

	protected override loginFor(error: FetchError): LoginRequest | undefined {
		return githubLoginFor(error);
	}

	protected face({ data, error }: Snapshot<GitHubUsage>, s: Settings): KeyFace {
		const metric = s.metric ?? "copilot";
		const runner = s.runner ?? "all";
		const label = t(metric === "copilot" ? "label.copilot" : metric === "actions-left" ? `label.actionsLeft.${runner}` : `label.actions.${runner}`);
		if (!data) return error ? this.errorFace(label, error) : { label, value: "…", level: "neutral" };

		const stale = !!error;
		const warnAt = Number(s.warnAt ?? 70);
		const critAt = Number(s.critAt ?? 90);

		if (metric === "actions-left") return { ...actionsLeftFace(data, s, runner), label, stale };

		// Copilot: the monthly allowance as GitHub's Copilot settings show it ("% used"), when it could be read.
		const quota = metric === "copilot" ? data.copilotQuota : undefined;
		if (quota?.unlimited) return { label, value: formatCompact(quota.used), sub: t("value.unlimited"), level: "neutral", stale };
		if (quota) {
			return {
				label,
				value: `${formatPercent(quota.percentUsed)}%`,
				percent: quota.percentUsed,
				marker: quota.resetsAt ? periodElapsedPercent(quota.resetsAt) : monthElapsedPercent(data.year, data.month),
				sub: `${formatCompact(quota.used)} / ${formatCompact(quota.entitlement)}`,
				level: levelFor(quota.percentUsed, warnAt, critAt),
				stale
			};
		}

		const items = metric === "copilot" ? copilotItems(data.items) : actionsItems(data.items, runner);
		const qty = sum(items, "grossQuantity");
		const amount = sum(items, s.money === "net" ? "netAmount" : "grossAmount");
		const budget = Number(s.budget) || 0;

		if (budget <= 0) {
			return { label, value: formatCompact(qty), sub: `$${amount.toFixed(2)}`, level: "neutral", stale };
		}
		const pct = (100 * qty) / budget;
		return {
			label,
			value: formatCompact(qty),
			sub: t("sub.budget", { pct: Math.round(pct), budget: formatCompact(budget) }),
			percent: pct,
			marker: monthElapsedPercent(data.year, data.month),
			level: levelFor(pct, warnAt, critAt),
			stale
		};
	}
}

/**
 * GitHub's per-minute prices of the standard runners (Linux 2-core, Windows 2-core, macOS), which turn the
 * included dollars into minutes. "All" counts in Linux minutes, as GitHub's own guide to the included amount does.
 */
const PRICE_PER_MINUTE: Record<Runner, number> = { all: 0.006, linux: 0.006, windows: 0.01, macos: 0.062 };

/** Minutes left of the included compute, a bar of the dollars used and the dollars left (or billed beyond it). */
function actionsLeftFace(data: GitHubUsage, s: Settings, runner: Runner): Omit<KeyFace, "label"> {
	const pool: ActionsPool | undefined = data.actionsPool;
	if (!pool) return { value: t("err.poolUnavailable"), level: "error" };
	const allowance = s.included && s.included !== "auto" ? Number(s.included) : pool.allowance;
	if (!allowance) return { value: t("value.setIncluded"), level: "error" };

	const left = Math.max(0, allowance - pool.used);
	const pct = (100 * pool.used) / allowance;
	return {
		// The epsilon keeps float division from losing a whole minute ($14.20 / $0.01 = 1419.999…).
		value: t("value.minutes", { n: formatCompact(Math.floor(left / PRICE_PER_MINUTE[runner] + 1e-6)) }),
		sub: pool.billed > 0 ? t("sub.billed", { amount: pool.billed.toFixed(2) }) : `$${left.toFixed(2)} / $${allowance}`,
		percent: pct,
		marker: monthElapsedPercent(data.year, data.month),
		level: levelFor(pct, Number(s.warnAt ?? 70), Number(s.critAt ?? 90))
	};
}

function actionsItems(items: UsageItem[], runner: Runner): UsageItem[] {
	return items.filter(
		(i) => i.product === "Actions" && i.unitType === "minutes" && (runner === "all" || i.sku.includes(runner))
	);
}

/** Copilot items in one unit (AI units when present), so different units are never added together. */
function copilotItems(items: UsageItem[]): UsageItem[] {
	const copilot = items.filter((i) => i.product === "Copilot");
	const unit = copilot.some((i) => i.unitType === "ai-units") ? "ai-units" : copilot[0]?.unitType;
	return copilot.filter((i) => i.unitType === unit);
}

function sum(items: UsageItem[], key: "grossQuantity" | "grossAmount" | "netAmount"): number {
	return items.reduce((n, i) => n + (i[key] ?? 0), 0);
}

/** One decimal like GitHub's own display ("79.5"), without a trailing ".0". */
function formatPercent(p: number): string {
	return String(Math.round(p * 10) / 10);
}

/** How far through the allowance period we are; the period is the month before the reset date. */
function periodElapsedPercent(resetsAt: string): number | undefined {
	const end = Date.parse(resetsAt);
	if (Number.isNaN(end)) return undefined;
	const start = new Date(end);
	start.setUTCMonth(start.getUTCMonth() - 1);
	return (100 * (Date.now() - start.getTime())) / (end - start.getTime());
}

/** Billing months are UTC calendar months. */
function monthElapsedPercent(year: number, month: number): number {
	const start = Date.UTC(year, month - 1, 1);
	const end = Date.UTC(year, month, 1);
	return (100 * (Date.now() - start)) / (end - start);
}
