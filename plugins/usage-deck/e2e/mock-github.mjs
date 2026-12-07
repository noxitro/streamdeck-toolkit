// Preloaded into the plugin process: fakes api.github.com so the GitHub checks need no account or network.
// MOCK_GITHUB: ok (default) | no-quota (copilot_internal unavailable) | unlimited | no-user-scope (gh OAuth token without `user`) | no-access (fine-grained PAT without Plan: read) | rate-limit | bad-token (401)
// Requests are echoed to stderr as "[github] <path>" for the harness to assert on.
const real = globalThis.fetch;
const mode = process.env.MOCK_GITHUB ?? "ok";

const summary = (account, extra) => ({
	timePeriod: { year: 2026, month: 10 },
	...extra,
	usageItems: [
		// Made-up figures (shape copied from a real reply).
		{ product: "Actions", sku: "actions_linux", unitType: "minutes", grossQuantity: 400, grossAmount: 2.4, netQuantity: 0, netAmount: 0 },
		{ product: "Actions", sku: "actions_windows", unitType: "minutes", grossQuantity: 1200, grossAmount: 12, netQuantity: 0, netAmount: 0 },
		{ product: "Actions", sku: "actions_storage", unitType: "gigabyte-hours", grossQuantity: 50, grossAmount: 0.02, netQuantity: 0, netAmount: 0 },
		{ product: "Copilot", sku: "copilot_ai_unit", unitType: "ai-units", grossQuantity: account === "acme" ? 9000 : 500, grossAmount: account === "acme" ? 90 : 5, netQuantity: 0, netAmount: 0 },
		{ product: "Copilot", sku: "coding_agent_ai_unit", unitType: "ai-units", grossQuantity: 25, grossAmount: 0.25, netQuantity: 0, netAmount: 0 }
	]
});

globalThis.fetch = async (url, init) => {
	const u = new URL(String(url));
	if (u.hostname !== "api.github.com") return real(url, init);
	process.stderr.write(`[github] ${u.pathname}\n`);
	if (mode === "rate-limit") return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
	if (mode === "bad-token") return new Response('{"message":"Bad credentials"}', { status: 401 });
	if (u.pathname === "/user") return Response.json({ login: "e2e-user" });
	if (u.pathname === "/copilot_internal/user") {
		if (mode === "no-quota") return new Response('{"message":"Not Found"}', { status: 404 });
		// Shape copied from a real reply; made-up figures.
		return Response.json({
			login: "e2e-user",
			copilot_plan: "individual",
			quota_reset_date: "2026-11-01",
			quota_reset_date_utc: "2026-11-01T00:00:00.000Z",
			quota_snapshots: {
				chat: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true, quota_id: "chat" },
				premium_interactions:
					mode === "unlimited"
						? { entitlement: 0, remaining: 0, quota_remaining: 0, percent_remaining: 100, credits_used: 525, unlimited: true, quota_id: "premium_interactions" }
						: { entitlement: 1500, remaining: 974, quota_remaining: 974.5, percent_remaining: 65, credits_used: 525, unlimited: false, quota_id: "premium_interactions" }
			}
		});
	}
	// GitHub attaches X-OAuth-Scopes to every response for OAuth tokens; fine-grained PATs get none.
	if (mode === "no-user-scope") {
		return new Response('{"message":"Not Found"}', { status: 404, headers: { "x-oauth-scopes": "gist, read:org, repo, workflow" } });
	}
	if (mode === "no-access") return new Response('{"message":"Not Found","secret_detail":"e2e-body-must-not-be-logged"}', { status: 404 });
	if (u.pathname === "/users/e2e-user/settings/billing/usage/summary") return Response.json(summary("e2e-user", { user: "e2e-user" }));
	if (u.pathname === "/organizations/acme/settings/billing/usage/summary") return Response.json(summary("acme", { organization: "acme" }));
	return new Response('{"message":"Not Found"}', { status: 404 });
};
