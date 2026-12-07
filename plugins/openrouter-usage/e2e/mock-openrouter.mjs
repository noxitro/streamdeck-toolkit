// Preloaded into the plugin process: fakes openrouter.ai so the checks need no account or network.
// The reply depends on the API key the plugin sends (all made-up figures; shape from the API reference):
//   sk-or-limited    $10 weekly cap, $7.50 left          sk-or-unlimited  no cap
//   sk-or-old        cap without limit_remaining          sk-or-slow       like limited, but replies after 1.5 s
//   sk-or-bad → 401  sk-or-rate → 429  sk-or-garbage → unexpected body  sk-or-net → network error
// Requests are echoed to stderr as "[openrouter] <path> <bearer token>" for the harness to assert on.
const real = globalThis.fetch;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const base = { label: "sk-or-v1-abc...xyz", include_byok_in_limit: false, is_free_tier: false, byok_usage: 0 };
const limited = {
	...base, limit: 10, limit_remaining: 7.5, limit_reset: "weekly",
	usage: 42.1234, usage_daily: 0.4213, usage_weekly: 2.5, usage_monthly: 9.87
};
const unlimited = {
	...base, limit: null, limit_remaining: null, limit_reset: null,
	usage: 123.45, usage_daily: 0.004, usage_weekly: 3.2, usage_monthly: 15.678
};
const old = { ...base, limit: 5, usage: 2, usage_daily: 0, usage_weekly: 0, usage_monthly: 2 };

globalThis.fetch = async (url, init) => {
	const u = new URL(String(url));
	if (u.hostname !== "openrouter.ai") return real(url, init);
	const auth = new Headers(init?.headers).get("authorization") ?? "";
	const key = auth.replace(/^Bearer /, "");
	process.stderr.write(`[openrouter] ${u.pathname} ${key}\n`);
	if (u.pathname !== "/api/v1/key") return new Response('{"error":{"code":404}}', { status: 404 });
	switch (key) {
		case "sk-or-limited":
			return Response.json({ data: limited });
		case "sk-or-unlimited":
			return Response.json({ data: unlimited });
		case "sk-or-old":
			return Response.json({ data: old });
		case "sk-or-slow":
			await sleep(1500);
			return Response.json({ data: { ...limited, usage_daily: 9 } });
		case "sk-or-rate":
			return new Response('{"error":{"code":429}}', { status: 429 });
		case "sk-or-garbage":
			return Response.json({ hello: "world" });
		case "sk-or-net":
			throw new TypeError("fetch failed");
		default:
			return new Response('{"error":{"code":401,"message":"e2e-body-must-not-be-logged"}}', { status: 401 });
	}
};
