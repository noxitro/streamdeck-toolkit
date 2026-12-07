// E2E: a fake Stream Deck host that speaks the SDK WebSocket protocol to the built plugin (bin/plugin.js).
// Run with `npm run e2e`.
//   Phase A: plugin basics; GitHub through e2e/mock-github.mjs (E2E_REAL_GITHUB=1: the real API via `gh`, needs the user scope).
//   Phase B: Claude through e2e/fake-claude.mjs (success, fallback, errors); GitHub organization billing and log hygiene.
//   Phase C: Stream Deck language = ja.
//   Phase D: a press on a key that needs a login opens the login script (through e2e/fake-login.mjs: no window, no real login).
//   Phase R (only with E2E_REAL_CLAUDE=1): the real, auto-detected Claude Code CLI with the user's own login.
// Unless Phase R is enabled, the real Claude Code CLI and the user's Claude login are never used.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const SOURCE_PLUGIN_DIR = fileURLToPath(new URL("../com.noxitro.usagedeck.sdPlugin/", import.meta.url));
const FAKE_CLI = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const FAKE_LOGIN = fileURLToPath(new URL("./fake-login.mjs", import.meta.url));
const FAKE_GH = fileURLToPath(new URL("./fake-gh.mjs", import.meta.url));
const MOCK_GITHUB = new URL("./mock-github.mjs", import.meta.url);
const REAL_GITHUB = process.env.E2E_REAL_GITHUB === "1";
/** GitHub via the stub (a token so `gh` is never asked), or the real API when E2E_REAL_GITHUB=1. */
const github = (globals = {}) => (REAL_GITHUB ? { globals } : { preload: MOCK_GITHUB, globals: { githubToken: "ghp_e2e_mock", ...globals } });
// The SDK writes logs to <cwd>/logs, so the plugin runs from a temp copy: test logs never mix into the real plugin's.
const PLUGIN_DIR = path.join(mkdtempSync(path.join(os.tmpdir(), "usagedeck-e2e-plugin-")), "com.noxitro.usagedeck.sdPlugin");
cpSync(SOURCE_PLUGIN_DIR, PLUGIN_DIR, { recursive: true, filter: (src) => path.basename(src) !== "logs" });
process.on("exit", () => rmSync(path.dirname(PLUGIN_DIR), { recursive: true, force: true }));
const PLUGIN_LOG = path.join(PLUGIN_DIR, "logs", "com.noxitro.usagedeck.0.log");
const pluginLog = () => { try { return readFileSync(PLUGIN_LOG, "utf8"); } catch { return ""; } };
const OUT = new URL("./out/", import.meta.url);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// Scratch dir: a stand-in CLAUDE_CONFIG_DIR (must pass through to the CLI) and the fake CLI's invocation log.
const TMP = mkdtempSync(path.join(os.tmpdir(), "usagedeck-e2e-"));
process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));
const DEVICE = "DEV1";
const results = [];

function check(name, ok, detail = "") {
	results.push({ name, ok });
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

let hostCount = 0;
/**
 * Starts the plugin against a fake Stream Deck.
 * @param cli fake CLI mode ("ok" | "login" | "unsupported" | "text-login" | "hang" | "crash"), or null for no fake CLI.
 * @param gh fake `gh` mode ("token" | "none"), or null to leave `gh` alone (only reached when no token is set).
 * @param loginRunner false to run without the stand-in login runner (never on Windows: a press would open a real console).
 * @param signedIn start as if the login window had already been used (the stand-in CLIs answer as signed in).
 * @param cwd the folder to run the plugin from (default: the temp copy), e.g. the same copy through a UNC path.
 */
async function startHost({ globals = {}, env = {}, preload, language = "en", cli = "ok", gh = null, loginRunner = true, signedIn = false, cwd = PLUGIN_DIR } = {}) {
	const wss = new WebSocketServer({ port: 0 });
	const port = wss.address().port;
	const log = [];
	let socket;
	const state = { globals };
	const keySettings = new Map();
	const connected = new Promise((resolve) => {
		wss.on("connection", (ws) => {
			socket = ws;
			ws.on("message", (raw) => {
				const msg = JSON.parse(String(raw));
				log.push({ t: Date.now(), msg });
				if (msg.event === "getGlobalSettings") {
					ws.send(JSON.stringify({ event: "didReceiveGlobalSettings", id: msg.id, payload: { settings: state.globals } }));
				}
				if (msg.event === "setSettings") keySettings.set(msg.context, msg.payload);
				if (msg.event === "getSettings") {
					const k = keySettings.get(msg.context) ?? {};
					ws.send(JSON.stringify({ event: "didReceiveSettings", id: msg.id, action: k.action ?? CLAUDE, context: msg.context, device: DEVICE,
						payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: k.settings ?? k, state: 0 } }));
				}
				if (msg.event === "registerPlugin") resolve();
			});
		});
	});

	const cliLog = path.join(TMP, `cli-${++hostCount}.jsonl`);
	const cliEnv = cli
		? { USAGE_DECK_CLAUDE_CLI: FAKE_CLI, FAKE_CLAUDE_MODE: cli, FAKE_CLAUDE_LOG: cliLog, USAGE_DECK_CLI_TIMEOUT_MS: "1500" }
		: {};
	const loginLog = path.join(TMP, `login-${hostCount}.jsonl`);
	const loginMarker = path.join(TMP, `signed-in-${hostCount}`);
	if (signedIn) writeFileSync(loginMarker, "");
	// A press on a signed-out key must never open a real console or start a real login: always the stand-in.
	if (!loginRunner && process.platform === "win32") throw new Error("loginRunner: false would open a real console on Windows");
	const loginEnv = { ...(loginRunner && { USAGE_DECK_LOGIN_RUNNER: FAKE_LOGIN }), FAKE_LOGIN_LOG: loginLog, FAKE_LOGIN_MARKER: loginMarker };
	const ghEnv = gh ? { USAGE_DECK_GH_CLI: FAKE_GH, FAKE_GH_MODE: gh } : {};
	const info = {
		application: { font: "", language, platform: "windows", platformVersion: "10.0.26200", version: "7.1.0.0" },
		plugin: { uuid: "com.noxitro.usagedeck", version: "0.1.0.0" },
		devicePixelRatio: 2,
		colors: {},
		devices: [{ id: DEVICE, name: "Fake Deck", size: { columns: 5, rows: 3 }, type: 0 }]
	};
	const nodeArgs = [...(preload ? ["--import", String(preload)] : []), "bin/plugin.js",
		"-port", String(port), "-pluginUUID", "com.noxitro.usagedeck", "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)];
	const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("USAGE_DECK_") && !k.startsWith("FAKE_")
		// A developer's GH_TOKEN / GITHUB_TOKEN would change which GitHub keys offer a login. Only a host that talks to
		// the real API through the real gh (E2E_REAL_GITHUB=1, no stand-ins) keeps them.
		&& ((REAL_GITHUB && !gh && !preload) || !/^(GH_TOKEN|GITHUB_TOKEN)$/i.test(k))));
	const proc = spawn(process.execPath, nodeArgs, {
		cwd,
		// Credentials the plugin must NOT pass on to the CLI, and a config dir it must pass on.
		env: { ...baseEnv, ANTHROPIC_API_KEY: "sk-e2e-must-be-stripped", anthropic_auth_token: "e2e-must-be-stripped", CLAUDE_CODE_OAUTH_TOKEN: "e2e-must-be-stripped", CLAUDE_CONFIG_DIR: TMP, ...cliEnv, ...loginEnv, ...ghEnv, ...env },
		stdio: ["ignore", "pipe", "pipe"]
	});
	const stderr = [];
	proc.stderr.on("data", (d) => stderr.push(String(d)));
	proc.stdout.on("data", () => {});

	await Promise.race([connected, sleep(10_000).then(() => { throw new Error("plugin did not register: " + stderr.join("")); })]);

	const send = (event, context, action, payload) => {
		if (payload?.settings) keySettings.set(context, { action, settings: payload.settings });
		socket.send(JSON.stringify({ event, context, action, device: DEVICE, payload }));
	};
	const keyPayload = (settings, column) => ({ controller: "Keypad", coordinates: { column, row: 0 }, isInMultiAction: false, settings, state: 0 });

	return {
		log, stderr, state,
		/** Invocations of the fake CLI so far. */
		cliCalls: () => { try { return readFileSync(cliLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } },
		/** Login scripts the plugin has opened so far (through the stand-in runner). */
		loginCalls: () => { try { return readFileSync(loginLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } },
		/** Signs the stand-in CLIs out again (as if the login expired). */
		signOut: () => rmSync(loginMarker, { force: true }),
		/** Whether a stand-in login window has finished (it creates the marker when it closes). */
		loginFinished: () => existsSync(loginMarker),
		appear: (ctx, action, settings, col) => send("willAppear", ctx, action, keyPayload(settings, col)),
		disappear: (ctx, action, settings, col) => send("willDisappear", ctx, action, keyPayload(settings, col)),
		settings: (ctx, action, settings, col) => send("didReceiveSettings", ctx, action, keyPayload(settings, col)),
		keyDown: (ctx, action, settings, col) => send("keyDown", ctx, action, keyPayload(settings, col)),
		keyUp: (ctx, action, settings, col) => send("keyUp", ctx, action, keyPayload(settings, col)),
		piAppear: (ctx, action) => send("propertyInspectorDidAppear", ctx, action, undefined),
		sendToPlugin: (ctx, action, payload) => socket.send(JSON.stringify({ event: "sendToPlugin", context: ctx, action, payload })),
		setGlobals: (g) => { state.globals = g; socket.send(JSON.stringify({ event: "didReceiveGlobalSettings", payload: { settings: g } })); },
		/** Waits for a message matching pred that arrives after `since`. */
		waitFor: async (pred, { since = 0, timeout = 20_000 } = {}) => {
			const end = Date.now() + timeout;
			while (Date.now() < end) {
				// A predicate that takes no message waits for a condition outside the message log.
				if (pred.length === 0 && pred()) return true;
				const hit = pred.length === 0 ? undefined : log.find((e) => e.t >= since && pred(e.msg));
				if (hit) return hit.msg;
				await sleep(50);
			}
			return undefined;
		},
		/** Asks for the model dropdown's items the way the property inspector does. */
		models: async (ctx) => {
			send("propertyInspectorDidAppear", ctx, CLAUDE, undefined);
			await sleep(200);
			const t = Date.now();
			socket.send(JSON.stringify({ event: "sendToPlugin", context: ctx, action: CLAUDE, payload: { event: "models" } }));
			return (await waitForIn(log, (m) => m.event === "sendToPropertyInspector", t, 10_000))?.payload?.items;
		},
		stop: () => { proc.kill(); wss.close(); }
	};
}

async function waitForIn(log, pred, since, timeout) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		const hit = log.find((e) => e.t >= since && pred(e.msg));
		if (hit) return hit.msg;
		await sleep(50);
	}
	return undefined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const svgOf = (msg) => decodeURIComponent(msg.payload.image.split(",")[1]);
const textsOf = (msg) => [...svgOf(msg).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1].replace(/&#(\d+);/g, (_, c) => String.fromCharCode(c)));
const imageFor = (ctx) => (m) => m.event === "setImage" && m.context === ctx;
const settled = (ctx) => (m) => imageFor(ctx)(m) && !textsOf(m).includes("…");
let shot = 0;
const save = (name, msg) => msg && writeFileSync(new URL(`${String(++shot).padStart(2, "0")}-${name}.svg`, OUT), svgOf(msg));
const faceText = (msg) => (msg ? textsOf(msg).join(" | ") : "no image");

const CLAUDE = "com.noxitro.usagedeck.claude";
const GITHUB = "com.noxitro.usagedeck.github";

// ---------------------------------------------------------------- Phase A: plugin basics + GitHub
console.log(`\n=== Phase A: plugin basics; GitHub ${REAL_GITHUB ? "over the real network" : "via the API stub"}; Claude via a signed-out stand-in CLI ===`);
{
	// Settings left behind by the removed cookie source must be wiped, and must not switch the source.
	const legacy = { claudeSource: "cookie", claudeSessionKey: "sk-ant-sid01-legacy-e2e" };
	const gh = github(legacy);
	const h = await startHost({ ...gh, cli: "login" });
	check("A1 plugin registers over WebSocket", true);
	check("A2 plugin asks for global settings", !!(await h.waitFor((m) => m.event === "getGlobalSettings", { timeout: 5000 })));
	const wiped = await h.waitFor((m) => m.event === "setGlobalSettings", { timeout: 5000 });
	check("A2b a stored claude.ai session key from the removed cookie source is deleted from settings",
		!!wiped && !("claudeSessionKey" in wiped.payload) && !("claudeSource" in wiped.payload) && (REAL_GITHUB || wiped.payload.githubToken === "ghp_e2e_mock"),
		JSON.stringify(Object.keys(wiped?.payload ?? {})));

	const t0 = Date.now();
	h.appear("c1", CLAUDE, { metric: "five_hour" }, 0);
	h.appear("g1", GITHUB, { metric: "copilot" }, 1);
	h.appear("g2", GITHUB, { metric: "actions", budget: "2000" }, 2);

	const c1 = await h.waitFor(settled("c1"), { since: t0 });
	save("claude-cli-signed-out", c1);
	check("A3 Claude key with a signed-out CLI shows 'Run /login' (the legacy cookie setting is ignored)", !!c1 && textsOf(c1)[1] === "Run /login" && h.cliCalls().length >= 1, faceText(c1));

	const g1 = await h.waitFor(settled("g1"), { since: t0 });
	save("github-copilot", g1);
	check("A4 Copilot key shows % of the monthly allowance (100 − percent_remaining), a bar and 'used / allowance'",
		!!g1 && textsOf(g1)[0] === "Copilot" && /^\d+(\.\d)?%$/.test(textsOf(g1)[1] ?? "") && /^[\d,.k]+ \/ [\d,.k]+$/.test(textsOf(g1)[2] ?? "") && svgOf(g1).includes('y="98"')
		&& (REAL_GITHUB || (textsOf(g1)[1] === "35%" && textsOf(g1)[2] === "525 / 1,500")), faceText(g1));

	const g2 = await h.waitFor(settled("g2"), { since: t0 });
	save("github-actions-budget", g2);
	check("A5 Actions key with budget shows '% of 2,000' and a bar", !!g2 && /% of 2,000$/.test(textsOf(g2)[2] ?? "") && svgOf(g2).includes('y="98"')
		&& (REAL_GITHUB || textsOf(g2)[1] === "1,600"), faceText(g2));

	const ghRenders = h.log.filter((e) => imageFor("g1")(e.msg)).length;
	check("A6 one shared GitHub fetch feeds both GitHub keys", ghRenders <= 3, `g1 setImage count=${ghRenders}`);

	let t = Date.now();
	h.settings("g1", GITHUB, { metric: "actions", runner: "windows", money: "net" }, 1);
	const g1b = await h.waitFor(imageFor("g1"), { since: t, timeout: 3000 });
	save("github-actions-win-net", g1b);
	check("A7 settings change re-renders immediately (Actions Win, net $)", !!g1b && textsOf(g1b)[0] === "Actions Win", `${Date.now() - t}ms  ${faceText(g1b)}`);

	t = Date.now();
	h.keyDown("g1", GITHUB, {}, 1);
	await sleep(100);
	h.keyUp("g1", GITHUB, { metric: "actions", runner: "windows" }, 1);
	const g1c = await h.waitFor(imageFor("g1"), { since: t, timeout: 5000 });
	const alert1 = await h.waitFor((m) => m.event === "showAlert" && m.context === "g1", { since: t, timeout: 1000 });
	check("A8 short press refreshes (image re-sent, no alert)", !!g1c && !alert1);

	t = Date.now();
	h.keyDown("c1", CLAUDE, {}, 0);
	await sleep(750);
	h.keyUp("c1", CLAUDE, { metric: "five_hour" }, 0);
	const url = await h.waitFor((m) => m.event === "openUrl", { since: t, timeout: 3000 });
	check("A9 long press opens claude.ai usage page", url?.payload?.url === "https://claude.ai/settings/usage", url?.payload?.url);

	t = Date.now();
	h.keyDown("c1", CLAUDE, {}, 0);
	h.keyUp("c1", CLAUDE, { metric: "five_hour" }, 0);
	check("A10 short press on the signed-out Claude key opens the login script instead of alerting",
		!!(await h.waitFor(() => h.loginCalls().length === 1, { timeout: 5000 })) && !(await h.waitFor((m) => m.event === "showAlert" && m.context === "c1", { since: t, timeout: 300 })),
		`opened=${h.loginCalls().length}`);
	check("A11 the legacy session key never reaches the plugin's log or stderr",
		!pluginLog().includes("sk-ant-sid01-legacy-e2e") && !h.stderr.join("").includes("sk-ant-sid01-legacy-e2e"));
	h.stop();
}
{
	// Property inspectors must not load remote scripts (offline/proxy use, and nothing foreign next to the token field).
	const ui = fileURLToPath(new URL("../com.noxitro.usagedeck.sdPlugin/ui/", import.meta.url));
	const remote = ["claude.html", "github.html"].flatMap((f) =>
		[...readFileSync(path.join(ui, f), "utf8").matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]).filter((src) => /^[a-z]+:|^\/\//i.test(src)).map((src) => `${f}: ${src}`)
	);
	check("A12 property inspectors load only bundled scripts", remote.length === 0, remote.join(", "));
}

// ---------------------------------------------------------------- Phase B: Claude via the CLI (stand-in)
console.log("\n=== Phase B: Claude Code CLI delegation (stand-in CLI) ===");
{
	const h = await startHost({ cli: "ok" });
	const t0 = Date.now();
	const keys = [
		["five_hour", { metric: "five_hour" }],
		["seven_day", { metric: "seven_day" }],
		["model-Fable", { metric: "seven_day_model", model: "Fable" }],
		["model-default", { metric: "seven_day_model" }],
		["model-legacy-lowercase", { metric: "seven_day_model", model: "fable" }],
		["model-Sonnet", { metric: "seven_day_model", model: "Sonnet" }],
		["model-Opus-missing", { metric: "seven_day_model", model: "Opus" }],
		["extra", { metric: "extra_usage" }]
	];
	keys.forEach(([, settings], i) => h.appear(`m${i}`, CLAUDE, settings, i));
	const faces = {};
	for (let i = 0; i < keys.length; i++) {
		const m = await h.waitFor(settled(`m${i}`), { since: t0 });
		save(`claude-${keys[i][0]}`, m);
		faces[keys[i][0]] = m ? textsOf(m) : [];
	}
	console.log("      faces:", JSON.stringify(faces));
	const f = faces;
	check("B1 5h from limits[session]: 37% with reset countdown", f.five_hour[1] === "37%" && /^↻ 2h (10|11|12)m$/.test(f.five_hour[2] ?? ""), f.five_hour.join(" | "));
	check("B2 weekly from limits[weekly_all]: 81%", f.seven_day[1] === "81%" && /^↻ 1d (5|6)h$/.test(f.seven_day[2] ?? ""), f.seven_day.join(" | "));
	check("B3 model from limits[weekly_scoped] (Fable): 98%", f["model-Fable"][0] === "Fable wk" && f["model-Fable"][1] === "98%", f["model-Fable"].join(" | "));
	check("B4 no model chosen → first reported model (Fable)", f["model-default"].join() === f["model-Fable"].join());
	check("B5 old saved value 'fable' still matches Fable", f["model-legacy-lowercase"].join() === f["model-Fable"].join(), f["model-legacy-lowercase"].join(" | "));
	check("B6 legacy top-level window (seven_day_sonnet) still offered", f["model-Sonnet"][0] === "Sonnet wk" && f["model-Sonnet"][1] === "95%", f["model-Sonnet"].join(" | "));
	check("B7 model the plan doesn't report → 'not found'", f["model-Opus-missing"][1] === "—" && f["model-Opus-missing"][2] === "not found", f["model-Opus-missing"].join(" | "));
	check("B8 extra usage from spend: 24%/25%, $12.30/$50.00", /^2[45]%$/.test(f.extra[1] ?? "") && f.extra[2] === "$12.30/$50.00", f.extra.join(" | "));

	const items = await h.models("m0");
	check("B9 model dropdown = models from limits[] + legacy windows, no internal keys (nimbus_quill etc.)",
		JSON.stringify(items) === JSON.stringify([{ label: "Fable", value: "Fable" }, { label: "Sonnet", value: "Sonnet" }]), JSON.stringify(items));

	const calls = h.cliCalls();
	const c = calls[0] ?? { args: [] };
	check("B10 one CLI run serves all keys", calls.length === 1, `calls=${calls.length}`);
	const argAfter = (flag) => c.args[c.args.indexOf(flag) + 1];
	check("B11 CLI run: -p stream-json in/out + --verbose, user settings only, hooks off, no MCP, no session file",
		c.args[0] === "-p" && argAfter("--input-format") === "stream-json" && argAfter("--output-format") === "stream-json" && c.args.includes("--verbose")
			&& argAfter("--setting-sources") === "user" && argAfter("--settings") === JSON.stringify({ disableAllHooks: true })
			&& c.args.includes("--strict-mcp-config") && c.args.includes("--no-session-persistence"), JSON.stringify(c.args));
	await sleep(300);
	let cwdGone = false;
	try { readFileSync(c.cwd ?? ""); } catch (e) { cwdGone = e.code === "ENOENT"; }
	check("B12 CLI runs in a fresh private temp dir (usage-deck-*), removed afterwards", path.basename(c.cwd ?? "").startsWith("usage-deck-") && cwdGone, c.cwd);
	check("B13 API key / auth token (any case) / injected OAuth token are stripped; CLAUDE_CONFIG_DIR passes through",
		c.hasApiKey === false && c.hasAuthToken === false && c.hasOauthToken === false && c.configDir === TMP,
		JSON.stringify({ hasApiKey: c.hasApiKey, hasAuthToken: c.hasAuthToken, hasOauthToken: c.hasOauthToken, configDir: c.configDir }));

	// Manual refresh is limited to once a minute for the CLI source.
	const t = Date.now();
	h.keyDown("m0", CLAUDE, {}, 0);
	h.keyUp("m0", CLAUDE, { metric: "five_hour" }, 0);
	await h.waitFor(imageFor("m0"), { since: t, timeout: 3000 });
	check("B14 press within a minute reuses the last result (no new CLI run)", h.cliCalls().length === 1, `calls=${h.cliCalls().length}`);
	h.stop();
}
{
	const h = await startHost({ cli: "unsupported" });
	const t0 = Date.now();
	h.appear("f0", CLAUDE, { metric: "five_hour" }, 0);
	h.appear("f1", CLAUDE, { metric: "seven_day_model" }, 1);
	const f0 = await h.waitFor(settled("f0"), { since: t0 });
	const f1 = await h.waitFor(settled("f1"), { since: t0 });
	save("claude-text-fallback-5h", f0);
	save("claude-text-fallback-model", f1);
	check("B15 CLI without get_usage → falls back to '-p /usage' text (26%, Fable 80%)",
		f0 && textsOf(f0)[1] === "26%" && f1 && textsOf(f1)[0] === "Fable wk" && textsOf(f1)[1] === "80%", `${faceText(f0)} / ${faceText(f1)}`);
	check("B16 fallback ran '-p /usage' after the stream-json attempt", h.cliCalls().map((x) => (x.args.includes("/usage") ? "text" : "json")).join(",") === "json,text");
	h.stop();
}
for (const [mode, expected, label] of [
	["text-login", "Unavailable", "B17 no get_usage and no usage lines → 'Unavailable' (text can't tell signed-out from a failed fetch)"],
	["unavailable", "Unavailable", "B17b signed in but the CLI's usage fetch failed → 'Unavailable', not 'Run /login'"],
	["hang", "CLI timeout", "B18 CLI that never replies → 'CLI timeout'"],
	["text-hang", "CLI timeout", "B18b text fallback that never finishes → 'CLI timeout'"],
	["crash", "CLI error", "B19 CLI that crashes → 'CLI error'"]
]) {
	const h = await startHost({ cli: mode });
	const t0 = Date.now();
	h.appear("e0", CLAUDE, { metric: "five_hour" }, 0);
	const e0 = await h.waitFor(settled("e0"), { since: t0 });
	save(`claude-${mode}`, e0);
	check(label, !!e0 && textsOf(e0)[1] === expected, faceText(e0));
	if (mode === "crash" || mode === "unavailable") {
		// Not a login problem: a press retries and reports the failure, without opening anything.
		const t = Date.now();
		h.keyDown("e0", CLAUDE, {}, 0);
		h.keyUp("e0", CLAUDE, { metric: "five_hour" }, 0);
		const alerted = await h.waitFor((m) => m.event === "showAlert" && m.context === "e0", { since: t, timeout: 5000 });
		check(`B19b press on '${expected}' shows the alert and opens no login window`, !!alerted && h.loginCalls().length === 0 && textsOf(e0).length === 2, `opened=${h.loginCalls().length}`);
	}
	h.stop();
}
{
	const h = await startHost({ cli: null, globals: { claudePath: path.join(TMP, "no-such-claude.exe") } });
	const t0 = Date.now();
	h.appear("x0", CLAUDE, { metric: "five_hour" }, 0);
	const x0 = await h.waitFor(settled("x0"), { since: t0 });
	save("claude-cli-missing", x0);
	check("B20 claude path that doesn't exist → 'No claude CLI'", !!x0 && textsOf(x0)[1] === "No claude CLI", faceText(x0));
	h.stop();
}
{
	const h = await startHost({ cli: "login" });
	h.appear("d0", CLAUDE, { metric: "seven_day_model" }, 0);
	const items = await h.models("d0");
	check("B21 no data → dropdown shows the error instead of loading forever",
		JSON.stringify(items) === JSON.stringify([{ label: "Run /login", value: "", disabled: true }]), JSON.stringify(items));
	h.stop();
}
for (const [variant, name, expect] of [
	["uncapped", "B25 extra usage with no limit → amount only, no % and no bar", (t, svg) => t[1] === "$12.30" && !svg.includes('y="98"')],
	["blocked", "B26 extra usage cap reached (disabled + out_of_credits) → 100%, critical colour", (t, svg) => t[1] === "100%" && svg.includes("#f87171") && t[2] === "$50.00/$50.00"]
]) {
	const h = await startHost({ cli: "ok", env: { FAKE_CLAUDE_VARIANT: variant } });
	const t0 = Date.now();
	h.appear("v0", CLAUDE, { metric: "extra_usage" }, 0);
	const v0 = await h.waitFor(settled("v0"), { since: t0 });
	save(`claude-extra-${variant}`, v0);
	check(name, !!v0 && expect(textsOf(v0), svgOf(v0)), faceText(v0));
	h.stop();
}
{
	const h = await startHost({ cli: "ok", env: { FAKE_CLAUDE_VARIANT: "stale" } });
	const t0 = Date.now();
	h.appear("s0", CLAUDE, { metric: "five_hour" }, 0);
	h.appear("s1", CLAUDE, { metric: "seven_day" }, 1);
	const s0 = await h.waitFor(settled("s0"), { since: t0 });
	const s1 = await h.waitFor(settled("s1"), { since: t0 });
	save("claude-stale-expired-window", s0);
	save("claude-stale-cached", s1);
	const dot = (m) => !!m && svgOf(m).includes('cx="130"');
	check("B27 CLI answered from its old cache (as_of 2 h ago) → value kept, stale dot shown", !!s1 && textsOf(s1)[1] === "81%" && dot(s1), faceText(s1));
	check("B28 window already past its reset → '—' instead of the old %, stale dot", !!s0 && textsOf(s0)[1] === "—" && dot(s0), faceText(s0));
	h.stop();
}
{
	const h = await startHost({ cli: "ok", env: { FAKE_CLAUDE_DELAY_MS: "1200" } });
	const t0 = Date.now();
	h.appear("i0", CLAUDE, { metric: "five_hour" }, 0);
	await sleep(400);
	h.setGlobals({ claudePath: "C:/changed/while/fetching/claude.exe" });
	const i0 = await h.waitFor(settled("i0"), { since: t0, timeout: 15000 });
	await sleep(300);
	check("B29 settings changed during a fetch → that result is dropped and a new fetch runs", !!i0 && h.cliCalls().length === 2, `calls=${h.cliCalls().length} ${faceText(i0)}`);
	h.stop();
}
{
	const h = await startHost({ cli: "ok" });
	h.appear("l0", CLAUDE, { metric: "seven_day_model", model: "fable" }, 0);
	const t = Date.now();
	await h.models("l0");
	const saved = await h.waitFor((m) => m.event === "setSettings" && m.context === "l0", { since: t, timeout: 5000 });
	check("B30 an old saved model name ('fable') is rewritten to the server's name when the settings open",
		saved?.payload?.model === "Fable" && saved?.payload?.metric === "seven_day_model", JSON.stringify(saved?.payload));
	h.stop();
}
if (!REAL_GITHUB) {
	const h = await startHost({ preload: MOCK_GITHUB, globals: { githubToken: "ghp_e2e_mock", githubOrg: "acme" } });
	const t0 = Date.now();
	h.appear("o0", GITHUB, { metric: "copilot" }, 0);
	const o0 = await h.waitFor(settled("o0"), { since: t0 });
	save("github-org-copilot", o0);
	check("B22 githubOrg → organization billing endpoint (Copilot billed to the org)",
		!!o0 && textsOf(o0)[1] === "9,025" && h.stderr.join("").includes("[github] /organizations/acme/settings/billing/usage/summary") && !h.stderr.join("").includes("[github] /user\n")
			&& !h.stderr.join("").includes("/copilot_internal/"),
		faceText(o0));
	h.stop();
}
if (!REAL_GITHUB) {
	const h = await startHost({ preload: MOCK_GITHUB, globals: { githubToken: "ghp_e2e_mock", githubOrg: "acme/../../user" } });
	const t0 = Date.now();
	h.appear("o1", GITHUB, { metric: "copilot" }, 0);
	const o1 = await h.waitFor(settled("o1"), { since: t0 });
	check("B23 an organization name that isn't one is refused before any request", !!o1 && textsOf(o1)[1] === "Bad org name" && !h.stderr.join("").includes("/organizations/"), faceText(o1));
	h.stop();
}
// Actions minutes left of the included compute (stub: $1.80 Linux + $2.00 Windows in a private repository count;
// a public repository's run, a larger runner and storage don't).
for (const [mode, globals, keys, name] of REAL_GITHUB ? [] : [
	["ok", {}, [
		[{ metric: "actions-left" }, (t) => t[0] === "Actions left" && t[1] === "2,366 min" && t[2] === "$14.20 / $18"],
		[{ metric: "actions-left", runner: "windows" }, (t) => t[0] === "Win left" && t[1] === "1,420 min"],
		[{ metric: "actions-left", runner: "macos", included: "12" }, (t) => t[0] === "Mac left" && t[1] === "132 min" && t[2] === "$8.20 / $12"]
	], "B33 Actions left: Pro plan ($18) minus private standard-runner use ($3.80), in Linux / Windows / macOS minutes; 'Included' overrides the plan"],
	["pool-spent", {}, [[{ metric: "actions-left" }, (t, svg) => t[1] === "0 min" && t[2] === "Over: $3.00" && svg.includes("#f87171")]],
		"B34 included amount used up → 0 min, red, and the billed amount"],
	["unknown-plan", {}, [
		[{ metric: "actions-left" }, (t) => t[1] === "Set plan"],
		[{ metric: "actions-left", included: "18" }, (t) => t[1] === "2,366 min"]
	], "B35 plan name not known → 'Set plan' until 'Included' is chosen"],
	["no-detail", {}, [
		[{ metric: "actions-left" }, (t) => t[1] === "Unavailable"],
		[{ metric: "copilot" }, (t) => t[1] === "35%"]
	], "B36 detailed usage unreadable → only the Actions-left key says 'Unavailable'; other GitHub keys are unaffected"],
	["ok", { githubOrg: "acme" }, [[{ metric: "actions-left" }, (t) => t[1] === "1,366 min" && t[2] === "$8.20 / $12"]],
		"B37 organization: its plan (Free, $12) and its usage; repository names without the owner are matched too"]
]) {
	const h = await startHost({ preload: MOCK_GITHUB, env: { MOCK_GITHUB: mode }, globals: { githubToken: "ghp_e2e_mock", ...globals } });
	const t0 = Date.now();
	keys.forEach(([settings], i) => h.appear(`p${i}`, GITHUB, settings, i));
	const faces = [];
	let ok = true;
	for (const [i, [, expect]] of keys.entries()) {
		const face = await h.waitFor(settled(`p${i}`), { since: t0 });
		save(`github-actions-left-${mode}${globals.githubOrg ? "-org" : ""}-${i}`, face);
		faces.push(faceText(face));
		ok &&= !!face && expect(textsOf(face), svgOf(face));
	}
	check(name, ok && (!globals.githubOrg || h.stderr.join("").includes("[github] /orgs/acme/repos")), faces.join("  //  "));
	h.stop();
}
for (const [mode, expect, name] of REAL_GITHUB ? [] : [
	["no-quota", (t) => t[1] === "525" && t[2] === "$5.25", "B31 Copilot allowance unreadable → falls back to the billing total (units + $)"],
	["unlimited", (t) => t[1] === "525" && t[2] === "Unlimited", "B32 unlimited allowance → count + 'Unlimited', no %"]
]) {
	const h = await startHost({ preload: MOCK_GITHUB, env: { MOCK_GITHUB: mode }, globals: { githubToken: "ghp_e2e_mock" } });
	const t0 = Date.now();
	h.appear("q0", GITHUB, { metric: "copilot" }, 0);
	const q0 = await h.waitFor(settled("q0"), { since: t0 });
	save(`github-copilot-${mode}`, q0);
	check(name, !!q0 && expect(textsOf(q0)), faceText(q0));
	h.stop();
}
for (const [mode, expected, name] of REAL_GITHUB ? [] : [
	["no-user-scope", "Needs user scope", "B24 gh token without the user scope → 'Needs user scope' (from X-OAuth-Scopes)"],
	["no-access", "No access", "B24a no billing access and no scope header (fine-grained PAT) → 'No access'; response body not logged"],
	["rate-limit", "Rate limit", "B25b 403 with x-ratelimit-remaining: 0 → 'Rate limit', not 'No access'"]
]) {
	const h = await startHost({ preload: MOCK_GITHUB, env: { MOCK_GITHUB: mode }, globals: { githubToken: "ghp_e2e_mock" } });
	const t0 = Date.now();
	h.appear("n0", GITHUB, { metric: "copilot" }, 0);
	const n0 = await h.waitFor(settled("n0"), { since: t0 });
	await sleep(300);
	const leaked = pluginLog().includes("e2e-body-must-not-be-logged") || h.stderr.join("").includes("e2e-body-must-not-be-logged");
	check(name, !!n0 && textsOf(n0)[1] === expected && !leaked, `${faceText(n0)}${leaked ? " (body leaked into the log)" : ""}`);
	h.stop();
}

// ---------------------------------------------------------------- Phase C: Japanese UI
console.log("\n=== Phase C: Stream Deck language = ja ===");
{
	const h = await startHost({ ...github(), language: "ja", cli: "login" });
	const t0 = Date.now();
	h.appear("jc", CLAUDE, { metric: "five_hour" }, 0);
	h.appear("jg", GITHUB, { metric: "actions", runner: "windows", budget: "2000" }, 1);
	const jc = await h.waitFor(settled("jc"), { since: t0 });
	save("ja-claude-signed-out", jc);
	check("C1 ja: label, CLI error and the press hint are Japanese", !!jc && textsOf(jc)[0] === "Claude 5時間" && textsOf(jc)[1] === "要ログイン" && textsOf(jc)[2] === "押してログイン", faceText(jc));
	const size = jc && Number(svgOf(jc).match(/font-size="(\d+)"[^>]*>要ログイン/)?.[1]);
	check("C1b ja: full-width text is shrunk to fit the key (5 chars ≤ 25px)", !!size && size <= 25, `font-size=${size}`);
	const jg = await h.waitFor(settled("jg"), { since: t0 });
	save("ja-github-actions-budget", jg);
	check("C2 ja: budget line is Japanese", !!jg && /^上限2,000の\d+%$/.test(textsOf(jg)[2] ?? ""), faceText(jg));
	const t1 = Date.now();
	h.appear("jl", GITHUB, { metric: "actions-left" }, 2);
	const jl = await h.waitFor(settled("jl"), { since: t1 });
	save("ja-github-actions-left", jl);
	check("C2b ja: Actions left reads '残り' and minutes as '分'", !!jl && textsOf(jl)[0] === "Actions 残り" && /^[\d,.k]+分$|^枠を設定$/.test(textsOf(jl)[1] ?? "")
		&& (REAL_GITHUB || textsOf(jl)[1] === "2,366分"), faceText(jl));
	h.stop();
}
{
	const h = await startHost({ language: "ja", cli: "ok" });
	const t0 = Date.now();
	h.appear("j0", CLAUDE, { metric: "five_hour" }, 0);
	h.appear("j1", CLAUDE, { metric: "seven_day_model", model: "Opus" }, 1);
	h.appear("j2", CLAUDE, { metric: "seven_day" }, 2);
	h.appear("j3", CLAUDE, { metric: "seven_day_model" }, 3);
	const [j0, j1, j2, j3] = await Promise.all(["j0", "j1", "j2", "j3"].map((c) => h.waitFor(settled(c), { since: t0 })));
	[j0, j1, j2, j3].forEach((m, i) => save(`ja-claude-${i}`, m));
	check("C3 ja: reset countdown in 時間/分", !!j0 && /^↻ 2時間(10|11|12)分$/.test(textsOf(j0)[2] ?? ""), faceText(j0));
	check("C4 ja: days countdown in 日/時間", !!j2 && /^↻ 1日(5|6)時間$/.test(textsOf(j2)[2] ?? ""), faceText(j2));
	check("C5 ja: model label from the server name (Fable 週間)", !!j3 && textsOf(j3)[0] === "Fable 週間" && textsOf(j3)[1] === "98%", faceText(j3));
	check("C6 ja: unreported model → 未検出", !!j1 && textsOf(j1)[0] === "Opus 週間" && textsOf(j1)[2] === "未検出", faceText(j1));
	h.stop();
}

// ---------------------------------------------------------------- Phase D: a press signs in
console.log("\n=== Phase D: a press on a key that needs a login opens the login script (stand-in runner) ===");
const press = (h, ctx, action) => { h.keyDown(ctx, action, {}, 0); h.keyUp(ctx, action, {}, 0); };
const alertFor = (ctx) => (m) => m.event === "showAlert" && m.context === ctx;
{
	// The "window" stays open for 1.5 s, then the stand-in CLI answers as signed in.
	const h = await startHost({ cli: "login", env: { FAKE_LOGIN_DELAY_MS: "1500" } });
	const t0 = Date.now();
	h.appear("d0", CLAUDE, { metric: "five_hour" }, 0);
	const d0 = await h.waitFor(settled("d0"), { since: t0 });
	save("claude-signed-out-hint", d0);
	check("D1 signed-out Claude key says a press signs in", !!d0 && textsOf(d0)[1] === "Run /login" && textsOf(d0)[2] === "Press to sign in", faceText(d0));

	const t = Date.now();
	press(h, "d0", CLAUDE);
	const opened = await h.waitFor(() => h.loginCalls().length > 0, { since: 0, timeout: 8000 });
	await sleep(300);
	press(h, "d0", CLAUDE); // while the window is still open
	const c = h.loginCalls()[0] ?? { args: [] };
	check("D2 press on the signed-out Claude key opens login/claude-login.bat, which exists there",
		!!opened && c.script === "claude-login.bat" && c.args.length === 0 && path.basename(c.cwd ?? "") === "login" && c.exists === true, JSON.stringify({ script: c.script, args: c.args, exists: c.exists }));
	// Under the test seam the polls run `node fake-claude.mjs`, so the executable they resolve is this Node.
	check("D3 the script gets the CLI the polls use, the same cleaned environment and its on-screen text",
		c.claude === process.execPath && c.hasApiKey === false && c.hasAuthToken === false && c.hasOauthToken === false
			&& /claude\.ai/.test(c.intro ?? "") && !!c.failed && !!c.done && c.missing === null,
		JSON.stringify({ claude: c.claude === process.execPath, hasApiKey: c.hasApiKey, hasAuthToken: c.hasAuthToken, hasOauthToken: c.hasOauthToken, intro: c.intro, done: !!c.done }));
	const d0b = await h.waitFor((m) => imageFor("d0")(m) && textsOf(m)[1] === "37%", { since: t, timeout: 10000 });
	save("claude-after-login", d0b);
	check("D4 when the window closes the key refetches by itself and shows usage", !!d0b, faceText(d0b));
	check("D5 a second press while the window is open doesn't open another", h.loginCalls().length === 1, `opened=${h.loginCalls().length}`);
	check("D6 opening the login is not reported as a failure (no alert)", !(await h.waitFor(alertFor("d0"), { since: t, timeout: 300 })));
	h.stop();
}
if (!REAL_GITHUB) {
	{
		const h = await startHost({ preload: MOCK_GITHUB, gh: "none" });
		const t0 = Date.now();
		h.appear("d1", GITHUB, { metric: "copilot" }, 0);
		const d1 = await h.waitFor(settled("d1"), { since: t0 });
		save("github-no-token-hint", d1);
		check("D7 no token and gh signed out → 'No token' with the press hint", !!d1 && textsOf(d1)[1] === "No token" && textsOf(d1)[2] === "Press to sign in", faceText(d1));
		const t = Date.now();
		press(h, "d1", GITHUB);
		const d1b = await h.waitFor((m) => imageFor("d1")(m) && textsOf(m)[1] === "35%", { since: t, timeout: 10000 });
		const c = h.loginCalls()[0] ?? { args: [] };
		check("D8 press opens login/github-login.bat login (with its own text); afterwards the key reads gh's new token and shows usage",
			c.script === "github-login.bat" && c.args.join() === "login" && c.exists === true && /user/.test(c.intro ?? "") && !!c.missing && !!c.done
				&& h.loginCalls().length === 1 && !!d1b, `${c.script} ${c.args} / ${faceText(d1b)}`);
		h.stop();
	}
	{
		const h = await startHost({ preload: MOCK_GITHUB, gh: "token", env: { MOCK_GITHUB: "no-user-scope" } });
		const t0 = Date.now();
		h.appear("d2", GITHUB, { metric: "copilot" }, 0);
		const d2 = await h.waitFor(settled("d2"), { since: t0 });
		const t = Date.now();
		press(h, "d2", GITHUB);
		await h.waitFor(() => h.loginCalls().length > 0, { timeout: 8000 });
		const c = h.loginCalls()[0] ?? { args: [] };
		check("D9 gh token without the user scope → press opens github-login.bat refresh (adds the scope)",
			!!d2 && textsOf(d2)[1] === "Needs user scope" && textsOf(d2)[2] === "Press to sign in" && c.script === "github-login.bat" && c.args.join() === "refresh" && c.exists === true
				&& !(await h.waitFor(alertFor("d2"), { since: t, timeout: 300 })), `${faceText(d2)} / ${c.script} ${c.args}`);
		h.stop();
	}
	{
		// A token typed into the settings can't be fixed by signing gh in: the press only reports the failure.
		const h = await startHost({ preload: MOCK_GITHUB, gh: "token", env: { MOCK_GITHUB: "no-user-scope" }, globals: { githubToken: "ghp_e2e_mock" } });
		const t0 = Date.now();
		h.appear("d3", GITHUB, { metric: "copilot" }, 0);
		const d3 = await h.waitFor(settled("d3"), { since: t0 });
		const t = Date.now();
		press(h, "d3", GITHUB);
		const alerted = await h.waitFor(alertFor("d3"), { since: t, timeout: 5000 });
		check("D10 a token from the settings without the scope → no hint, alert, no login window",
			!!d3 && textsOf(d3)[1] === "Needs user scope" && textsOf(d3).length === 2 && !!alerted && h.loginCalls().length === 0, `${faceText(d3)} opened=${h.loginCalls().length}`);
		h.stop();
	}
}
{
	const h = await startHost({ cli: "login", language: "ja" });
	const t0 = Date.now();
	h.appear("d4", CLAUDE, { metric: "five_hour" }, 0);
	await h.waitFor(settled("d4"), { since: t0 });
	press(h, "d4", CLAUDE);
	await h.waitFor(() => h.loginCalls().length > 0, { timeout: 8000 });
	const c = h.loginCalls()[0] ?? {};
	check("D11 ja: the script's on-screen text is Japanese", /ログイン/.test(c.intro ?? "") && /ログイン/.test(c.failed ?? ""), c.intro);
	h.stop();
}
if (process.platform !== "win32") {
	// The scripts are Windows batch files: elsewhere a press reports the failure as before.
	const h = await startHost({ cli: "login", loginRunner: false });
	const t0 = Date.now();
	h.appear("d5", CLAUDE, { metric: "five_hour" }, 0);
	const d5 = await h.waitFor(settled("d5"), { since: t0 });
	const t = Date.now();
	press(h, "d5", CLAUDE);
	check("D12 not Windows → no hint, a press shows the alert", !!d5 && textsOf(d5).length === 2 && !!(await h.waitFor(alertFor("d5"), { since: t, timeout: 5000 })), faceText(d5));
	h.stop();
}

{
	// Signed in at first (usage on the key), then signed out: the key keeps the old values with the stale dot.
	const h = await startHost({ preload: MOCK_GITHUB, gh: "none", signedIn: true, env: { FAKE_LOGIN_DELAY_MS: "800" } });
	const t0 = Date.now();
	h.appear("d6", GITHUB, { metric: "copilot" }, 0);
	const before = await h.waitFor((m) => settled("d6")(m) && textsOf(m)[1] === "35%", { since: t0 });
	h.signOut();
	await sleep(16_000); // past GitHub's manual-refresh debounce, so the press really refetches
	const t = Date.now();
	press(h, "d6", GITHUB);
	const hinted = await h.waitFor((m) => imageFor("d6")(m) && textsOf(m)[2] === "Press to sign in", { since: t, timeout: 8000 });
	save("github-signed-out-over-old-data", hinted);
	const after = await h.waitFor((m) => imageFor("d6")(m) && textsOf(m)[1] === "35%" && textsOf(m)[2] !== "Press to sign in", { since: t + 800, timeout: 10000 });
	check("D13 signed out while old values are shown → the bottom line says 'Press to sign in', the values and stale dot stay",
		!!before && !!hinted && textsOf(hinted)[1] === "35%" && svgOf(hinted).includes('cx="130"'), faceText(hinted));
	check("D14 that press opens the login (one window, no alert) and the key is back to normal after it",
		h.loginCalls().length === 1 && h.loginCalls()[0].args.join() === "login" && !!after && !(await h.waitFor(alertFor("d6"), { since: t, timeout: 300 })),
		`opened=${h.loginCalls().length} / ${faceText(after)}`);
	h.stop();
}
{
	// A second press while the window is open starts a fetch that is still running when the window closes.
	// The CLI timeout is raised above the reply delay (the harness default is 1500 ms).
	const h = await startHost({ cli: "login", env: { FAKE_CLAUDE_DELAY_MS: "1500", FAKE_LOGIN_DELAY_MS: "600", USAGE_DECK_CLI_TIMEOUT_MS: "6000" } });
	const t0 = Date.now();
	h.appear("d7", CLAUDE, { metric: "five_hour" }, 0);
	await h.waitFor(settled("d7"), { since: t0 });
	const t = Date.now();
	press(h, "d7", CLAUDE);
	await h.waitFor(() => h.loginCalls().length > 0, { timeout: 8000 });
	press(h, "d7", CLAUDE); // while the window is open: starts a fetch that predates the sign-in
	await h.waitFor(() => h.loginFinished(), { timeout: 8000 });
	press(h, "d7", CLAUDE); // right after the window closed: joins that same fetch
	const usage = await h.waitFor((m) => imageFor("d7")(m) && textsOf(m)[1] === "37%", { since: t, timeout: 15000 });
	await sleep(500);
	check("D15 a fetch that started before the sign-in doesn't reopen the window (press while open, and right after it closed); the key ends up showing usage",
		!!usage && h.loginCalls().length === 1 && !(await h.waitFor(alertFor("d7"), { since: t, timeout: 300 })), `opened=${h.loginCalls().length} / ${faceText(usage)}`);
	h.stop();
}
{
	// The window closes after the key left the screen (page switched): no CLI run for nobody.
	const h = await startHost({ cli: "login", env: { FAKE_LOGIN_DELAY_MS: "800" } });
	const t0 = Date.now();
	h.appear("d8", CLAUDE, { metric: "five_hour" }, 0);
	await h.waitFor(settled("d8"), { since: t0 });
	press(h, "d8", CLAUDE);
	await h.waitFor(() => h.loginCalls().length > 0, { timeout: 8000 });
	await sleep(200); // let the press's own fetch finish
	h.disappear("d8", CLAUDE, { metric: "five_hour" }, 0);
	const runs = h.cliCalls().length;
	await sleep(1500);
	check("D16 window closes after the key left the screen → no fetch until a key is shown again", h.cliCalls().length === runs, `runs ${runs} → ${h.cliCalls().length}`);
	h.stop();
}
{
	// Another source's window closing during a press must not swallow that press: the GitHub window closes while
	// the Claude key's refresh runs.
	for (const [mode, expectWindow, name] of [
		["login", true, "D19 GitHub's window closes during a Claude press → the Claude window still opens"],
		["unavailable", false, "D20 same, with a Claude error a login can't fix → the press still alerts"]
	]) {
		const h = await startHost({ preload: MOCK_GITHUB, gh: "none", cli: mode, env: { FAKE_CLAUDE_DELAY_MS: "1500", FAKE_LOGIN_DELAY_MS: "500", USAGE_DECK_CLI_TIMEOUT_MS: "6000" } });
		const t0 = Date.now();
		h.appear("x1", GITHUB, { metric: "copilot" }, 0);
		h.appear("x2", CLAUDE, { metric: "five_hour" }, 1);
		await Promise.all([h.waitFor(settled("x1"), { since: t0 }), h.waitFor(settled("x2"), { since: t0 })]);
		const t = Date.now();
		press(h, "x1", GITHUB);
		await h.waitFor(() => h.loginCalls().length > 0, { timeout: 8000 });
		press(h, "x2", CLAUDE);
		const outcome = expectWindow
			? await h.waitFor(() => h.loginCalls().some((c) => c.script === "claude-login.bat"), { timeout: 10000 })
			: await h.waitFor(alertFor("x2"), { since: t, timeout: 10000 });
		check(name, !!outcome && h.loginFinished(), h.loginCalls().map((c) => c.script).join(", "));
		h.stop();
	}
}
if (process.platform === "win32") {
	// The same plugin copy through the administrative share: cmd.exe can't run the bat from a UNC folder, so no hint
	// and a plain alert. (127.0.0.1, not localhost: Node can't load an ES module from \\localhost\.)
	const unc = `\\\\127.0.0.1\\${PLUGIN_DIR[0]}$${PLUGIN_DIR.slice(2)}`;
	if (!existsSync(path.join(unc, "bin", "plugin.js"))) {
		console.log(`SKIP  D21 UNC path (administrative share not reachable: ${unc})`);
	} else {
		const h = await startHost({ cli: "login", cwd: unc });
		const t0 = Date.now();
		h.appear("u0", CLAUDE, { metric: "five_hour" }, 0);
		const u0 = await h.waitFor(settled("u0"), { since: t0 });
		const t = Date.now();
		press(h, "u0", CLAUDE);
		const alerted = await h.waitFor(alertFor("u0"), { since: t, timeout: 5000 });
		check("D21 plugin folder on a UNC path → no hint, a press alerts and opens nothing",
			!!u0 && textsOf(u0)[1] === "Run /login" && textsOf(u0).length === 2 && !!alerted && h.loginCalls().length === 0, `${faceText(u0)} opened=${h.loginCalls().length}`);
		h.stop();
	}
}
if (!REAL_GITHUB) {
	{
		const h = await startHost({ preload: MOCK_GITHUB, gh: "token", env: { MOCK_GITHUB: "bad-token" } });
		const t0 = Date.now();
		h.appear("d9", GITHUB, { metric: "copilot" }, 0);
		const d9 = await h.waitFor(settled("d9"), { since: t0 });
		press(h, "d9", GITHUB);
		await h.waitFor(() => h.loginCalls().length > 0, { timeout: 8000 });
		const c = h.loginCalls()[0] ?? { args: [] };
		check("D17 gh's token rejected (401) → 'Auth error' with the hint; a press opens github-login.bat login",
			!!d9 && textsOf(d9)[1] === "Auth error" && textsOf(d9)[2] === "Press to sign in" && c.args.join() === "login" && c.exists === true, `${faceText(d9)} / ${c.script} ${c.args}`);
		h.stop();
	}
	{
		// gh answers with GH_TOKEN instead of its stored login and refuses to sign in while it is set.
		const h = await startHost({ preload: MOCK_GITHUB, gh: "token", env: { MOCK_GITHUB: "no-user-scope", GH_TOKEN: "e2e-env-token" } });
		const t0 = Date.now();
		h.appear("d10", GITHUB, { metric: "copilot" }, 0);
		const d10 = await h.waitFor(settled("d10"), { since: t0 });
		const t = Date.now();
		press(h, "d10", GITHUB);
		const alerted = await h.waitFor(alertFor("d10"), { since: t, timeout: 5000 });
		check("D18 GH_TOKEN in the environment → no hint, a press alerts and opens nothing",
			!!d10 && textsOf(d10)[1] === "Needs user scope" && textsOf(d10).length === 2 && !!alerted && h.loginCalls().length === 0, `${faceText(d10)} opened=${h.loginCalls().length}`);
		h.stop();
	}
}

// ---------------------------------------------------------------- Phase R: the real CLI (opt-in)
if (process.env.E2E_REAL_CLAUDE === "1") {
	console.log("\n=== Phase R: real Claude Code CLI (auto-detected, your login) ===");
	// The user's real config dir (undefined → not set), not the scratch one the other phases use.
	const h = await startHost({ cli: null, env: { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } });
	const t0 = Date.now();
	h.appear("R0", CLAUDE, { metric: "five_hour" }, 0);
	h.appear("R1", CLAUDE, { metric: "seven_day" }, 1);
	h.appear("R2", CLAUDE, { metric: "seven_day_model" }, 2);
	const [r0, r1, r2] = await Promise.all(["R0", "R1", "R2"].map((c) => h.waitFor(settled(c), { since: t0, timeout: 60000 })));
	[r0, r1, r2].forEach((m, i) => save(`real-claude-${i}`, m));
	const pct = (m) => !!m && /^\d+%$/.test(textsOf(m)[1] ?? "");
	check("R1 real CLI: 5h, weekly and a per-model week all show a percentage", pct(r0) && pct(r1) && pct(r2), `${faceText(r0)} / ${faceText(r1)} / ${faceText(r2)}`);
	console.log(`      took ${Date.now() - t0} ms`);
	h.stop();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
