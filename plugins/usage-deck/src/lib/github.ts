import { execFile } from "node:child_process";
import { promisify } from "node:util";

import streamDeck from "@elgato/streamdeck";

import { FetchError } from "./poller";

export type UsageItem = {
	product: string;
	sku: string;
	grossQuantity: number;
	grossAmount: number;
	netQuantity: number;
	netAmount: number;
	unitType: string;
};

export type GitHubUsage = {
	/** The user or organization the usage belongs to. */
	account: string;
	year: number;
	month: number;
	items: UsageItem[];
	/** The signed-in user's Copilot allowance, when it could be read (not for organization billing). */
	copilotQuota?: CopilotQuota;
	/** How much of the month's included Actions compute is used; undefined when it could not be read. */
	actionsPool?: ActionsPool;
};

/**
 * The month's included Actions compute. GitHub grants it as a dollar amount (Free $12, Pro/Team $18,
 * Enterprise Cloud $300), shared by standard GitHub-hosted runners in private and internal repositories.
 */
export type ActionsPool = {
	/** The included amount in USD for the account's plan, when the plan is one we know. */
	allowance?: number;
	/** USD of standard-runner use in private/internal repositories this month, before the included discount. */
	used: number;
	/** USD of that use billed beyond the included amount. */
	billed: number;
};

/** Monthly Copilot allowance ("premium interactions"), as Copilot's own clients and settings page show it. */
export type CopilotQuota = {
	/** Percent of the allowance used (100 − the server's percent_remaining); can exceed 100 with overage. */
	percentUsed: number;
	used: number;
	entitlement: number;
	unlimited: boolean;
	/** ISO date the allowance resets. */
	resetsAt?: string;
};

export type GitHubAuth = {
	/** Personal access token. When unset, `gh auth token` is used. */
	githubToken?: string;
	/**
	 * Organization whose billing to show instead of the user's own. Needed when Copilot is billed to an
	 * organization/enterprise: that usage never appears in the user-level endpoints. Requires an org admin.
	 */
	githubOrg?: string;
};

let cachedLogin: { token: string; login: string; plan?: string } | undefined;

/**
 * Included Actions compute (USD/month) by plan name, as GET /user and GET /orgs/{org} report it. GitHub documents
 * the amounts per plan but not the names, so an unknown name leaves the allowance to the key's settings.
 */
const INCLUDED_USD: Record<string, number> = { free: 12, pro: 18, team: 18, enterprise: 300 };

/**
 * SKUs of the standard GitHub-hosted runners, the only ones that draw on the included compute. Larger runners,
 * storage and self-hosted runners don't.
 */
const STANDARD_RUNNER_SKUS = new Set(["actions_linux", "actions_linux_slim", "actions_linux_arm", "actions_windows", "actions_windows_arm", "actions_macos"]);

/** GitHub account names: alphanumerics and single hyphens, ≤ 39 chars. Anything else never reaches the URL. */
const ACCOUNT_NAME = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

/**
 * Current month's usage from the enhanced billing platform:
 * `GET /users/{user}/settings/billing/usage/summary` (personal account; a `gh` OAuth token needs the `user`
 * scope, a fine-grained PAT the "Plan" read permission), or with `githubOrg`
 * `GET /organizations/{org}/settings/billing/usage/summary` (organization administrators only).
 */
export async function fetchGitHubUsage(auth: GitHubAuth): Promise<GitHubUsage> {
	const token = auth.githubToken?.trim() || (await ghCliToken());
	if (!token) throw new FetchError("err.noToken", "No GitHub token: run `gh auth login` or set a token");

	const org = auth.githubOrg?.trim();
	let route: string;
	let account: string;
	if (org) {
		if (!ACCOUNT_NAME.test(org)) throw new FetchError("err.badOrg", `invalid organization name: ${JSON.stringify(org)}`);
		route = `/organizations/${org}/settings/billing/usage/summary`;
		account = org;
	} else {
		if (cachedLogin?.token !== token) {
			const user = await api<{ login: string; plan?: { name?: string } }>("/user", token);
			cachedLogin = { token, login: user.login, plan: user.plan?.name };
		}
		route = `/users/${cachedLogin.login}/settings/billing/usage/summary`;
		account = cachedLogin.login;
	}

	const [summary, copilotQuota, actionsPool] = await Promise.all([
		api<{ timePeriod: { year: number; month: number }; usageItems: UsageItem[] }>(route, token),
		// The allowance is per user, so it only makes sense next to the user's own billing.
		org ? Promise.resolve(undefined) : fetchCopilotQuota(token),
		fetchActionsPool(token, org ? { org } : { user: account, plan: cachedLogin?.plan })
	]);
	return { account, year: summary.timePeriod.year, month: summary.timePeriod.month, items: summary.usageItems ?? [], copilotQuota, actionsPool };
}

type DetailedUsageItem = {
	product?: string;
	sku?: string;
	grossAmount?: number;
	netAmount?: number;
	repositoryName?: string;
};

/**
 * How much of the included Actions compute this month's use has taken. No endpoint reports it: the billing
 * reports count free public-repository runs as discounted usage too, so the included part is rebuilt from the
 * detailed usage (`GET …/settings/billing/usage`, one row per day, SKU and repository) by keeping
 * standard-runner rows outside the account's public repositories. Anything unexpected returns undefined
 * and only this key face says so.
 */
async function fetchActionsPool(token: string, owner: { org: string } | { user: string; plan?: string }): Promise<ActionsPool | undefined> {
	const now = new Date();
	const period = `year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`;
	const isOrg = "org" in owner;
	const name = isOrg ? owner.org : owner.user;
	try {
		const [usage, publicRepos, plan] = await Promise.all([
			api<{ usageItems?: DetailedUsageItem[] }>(`/${isOrg ? "organizations" : "users"}/${name}/settings/billing/usage?${period}`, token),
			listPublicRepos(token, isOrg ? `/orgs/${name}/repos?type=public` : `/users/${name}/repos?type=owner`),
			isOrg ? api<{ plan?: { name?: string } }>(`/orgs/${name}`, token).then((o) => o.plan?.name) : Promise.resolve(owner.plan)
		]);
		let used = 0;
		let billed = 0;
		for (const i of usage.usageItems ?? []) {
			if (i.product?.toLowerCase() !== "actions" || !STANDARD_RUNNER_SKUS.has(i.sku ?? "")) continue;
			if (i.repositoryName && publicRepos.has(i.repositoryName.toLowerCase())) continue;
			used += i.grossAmount ?? 0;
			billed += i.netAmount ?? 0;
		}
		return { allowance: plan ? INCLUDED_USD[plan.toLowerCase()] : undefined, used, billed };
	} catch (e) {
		streamDeck.logger.info(`[github] included Actions usage unavailable: ${String(e instanceof Error ? e.message : e)}`);
		return undefined;
	}
}

/** Names of the account's public repositories, both "name" and "owner/name", lowercased. */
async function listPublicRepos(token: string, route: string): Promise<Set<string>> {
	const names = new Set<string>();
	for (let page = 1; page <= 10; page++) {
		const repos = await api<{ name: string; full_name: string; private?: boolean }[]>(`${route}&per_page=100&page=${page}`, token);
		for (const r of repos) {
			if (r.private) continue;
			names.add(r.name.toLowerCase());
			names.add(r.full_name.toLowerCase());
		}
		if (repos.length < 100) break;
	}
	return names;
}

type QuotaSnapshot = {
	entitlement?: number;
	remaining?: number;
	quota_remaining?: number;
	percent_remaining?: number;
	credits_used?: number;
	unlimited?: boolean;
};

/**
 * `GET /copilot_internal/user` — undocumented; it is what Copilot's clients read to show "% used" of the monthly
 * allowance. Anything unexpected returns undefined, and the key falls back to the billing totals.
 */
async function fetchCopilotQuota(token: string): Promise<CopilotQuota | undefined> {
	try {
		const body = await api<{ quota_snapshots?: { premium_interactions?: QuotaSnapshot }; quota_reset_date_utc?: string; quota_reset_date?: string }>(
			"/copilot_internal/user",
			token
		);
		const q = body.quota_snapshots?.premium_interactions;
		if (!q || typeof q.entitlement !== "number") return undefined;
		const remaining = q.quota_remaining ?? q.remaining;
		const used = typeof q.credits_used === "number" ? q.credits_used : typeof remaining === "number" ? q.entitlement - remaining : undefined;
		const percentUsed =
			typeof q.percent_remaining === "number"
				? 100 - q.percent_remaining
				: used !== undefined && q.entitlement > 0
					? (100 * used) / q.entitlement
					: undefined;
		if (used === undefined || percentUsed === undefined) return undefined;
		return {
			percentUsed,
			used,
			entitlement: q.entitlement,
			unlimited: q.unlimited === true,
			resetsAt: body.quota_reset_date_utc ?? body.quota_reset_date ?? undefined
		};
	} catch (e) {
		streamDeck.logger.info(`[github] Copilot allowance unavailable, showing billing totals: ${String(e instanceof Error ? e.message : e)}`);
		return undefined;
	}
}

async function ghCliToken(): Promise<string | undefined> {
	// Test seam: run a JS stand-in for gh with this Node. Only the plugin's own environment can set it.
	const fake = process.env.USAGE_DECK_GH_CLI;
	const [file, prefix] = fake ? [process.execPath, [fake]] : ["gh", []];
	try {
		const { stdout } = await promisify(execFile)(file, [...prefix, "auth", "token"], { windowsHide: true, timeout: 10_000 });
		return stdout.trim() || undefined;
	} catch {
		return undefined;
	}
}

async function api<T>(route: string, token: string): Promise<T> {
	let res: Response;
	try {
		res = await fetch(`https://api.github.com${route}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
				"X-GitHub-Api-Version": "2022-11-28",
				"User-Agent": "usage-deck-streamdeck-plugin"
			},
			signal: AbortSignal.timeout(15_000)
		});
	} catch (e) {
		throw new FetchError("err.offline", `${route}: ${String(e)}`);
	}
	if (res.ok) return (await res.json()) as T;

	// Status and headers only: error bodies can echo account details into the plugin log.
	await res.body?.cancel();
	const rateLimited = res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after");
	if (rateLimited) throw new FetchError("err.rateLimit", `${res.status} ${route} (rate limited)`, true);
	if (res.status === 401) throw new FetchError("err.auth", `401 ${route}`);
	if (res.status === 403 || res.status === 404) {
		if (route.startsWith("/organizations/")) throw new FetchError("err.noAccess", `${res.status} ${route}: needs an organization administrator token`);
		// OAuth tokens (gh, classic PATs) list their scopes in this header; `gh auth login` doesn't grant `user`,
		// which the user billing endpoint needs. Fine-grained PATs send no header: their missing permission can't be named.
		const scopes = res.headers.get("x-oauth-scopes");
		if (scopes !== null && !scopes.split(",").map((s) => s.trim()).includes("user")) {
			throw new FetchError("err.needUserScope", `${res.status} ${route}: token scopes "${scopes}" lack user (gh auth refresh -h github.com -s user)`);
		}
		throw new FetchError("err.noAccess", `${res.status} ${route}: a fine-grained PAT needs the Plan (read) permission`);
	}
	throw new FetchError("err.http", `${res.status} ${route}`, res.status >= 500, { status: res.status });
}
