// E2E: a fake Stream Deck host that speaks the SDK WebSocket protocol to the built plugin (bin/plugin.js).
// Run with `npm run e2e`. openrouter.ai is replaced by e2e/mock-openrouter.mjs, so no account or network is used.
//   Phase A: English titles for capped / uncapped keys, custom formats, errors, press / hold, settings changes.
//   Phase B: Stream Deck language = ja.
//   Phase R (only with E2E_OPENROUTER_KEY set): the real openrouter.ai with that key (read-only, no cost).
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const UUID = "com.noxitro.openrouterusage";
const KEY = `${UUID}.key`;
const SOURCE_PLUGIN_DIR = fileURLToPath(new URL(`../${UUID}.sdPlugin/`, import.meta.url));
const MOCK = new URL("./mock-openrouter.mjs", import.meta.url);
// The SDK writes logs to <cwd>/logs, so the plugin runs from a temp copy: test logs never mix into the real plugin's.
const PLUGIN_DIR = path.join(mkdtempSync(path.join(os.tmpdir(), "openrouterusage-e2e-")), `${UUID}.sdPlugin`);
cpSync(SOURCE_PLUGIN_DIR, PLUGIN_DIR, { recursive: true, filter: (src) => path.basename(src) !== "logs" });
process.on("exit", () => rmSync(path.dirname(PLUGIN_DIR), { recursive: true, force: true }));
const pluginLog = () => { try { return readFileSync(path.join(PLUGIN_DIR, "logs", `${UUID}.0.log`), "utf8"); } catch { return ""; } };
const OUT = new URL("./out/", import.meta.url);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const DEVICE = "DEV1";
const results = [];
const transcript = [];

function check(name, ok, detail = "") {
	results.push({ name, ok });
	const line = `${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`;
	transcript.push(line);
	console.log(line);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const show = (title) => (title === undefined ? "no title" : JSON.stringify(title));

async function startHost({ language = "en", mock = true } = {}) {
	const wss = new WebSocketServer({ port: 0 });
	const port = wss.address().port;
	const log = [];
	let socket;
	const connected = new Promise((resolve) => {
		wss.on("connection", (ws) => {
			socket = ws;
			ws.on("message", (raw) => {
				const msg = JSON.parse(String(raw));
				log.push({ t: Date.now(), msg });
				if (msg.event === "getGlobalSettings") ws.send(JSON.stringify({ event: "didReceiveGlobalSettings", id: msg.id, payload: { settings: {} } }));
				if (msg.event === "registerPlugin") resolve();
			});
		});
	});

	const info = {
		application: { font: "", language, platform: "windows", platformVersion: "10.0.26200", version: "7.1.0.0" },
		plugin: { uuid: UUID, version: "0.1.0.0" },
		devicePixelRatio: 2,
		colors: {},
		devices: [{ id: DEVICE, name: "Fake Deck", size: { columns: 5, rows: 3 }, type: 0 }]
	};
	const proc = spawn(process.execPath, [...(mock ? ["--import", String(MOCK)] : []), "bin/plugin.js",
		"-port", String(port), "-pluginUUID", UUID, "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)], {
		cwd: PLUGIN_DIR,
		stdio: ["ignore", "pipe", "pipe"]
	});
	const stderr = [];
	proc.stderr.on("data", (d) => stderr.push(String(d)));
	proc.stdout.on("data", () => {});
	await Promise.race([connected, sleep(10_000).then(() => { throw new Error("plugin did not register: " + stderr.join("")); })]);

	let col = 0;
	const columns = new Map();
	const send = (event, ctx, settings) => {
		if (!columns.has(ctx)) columns.set(ctx, col++);
		socket.send(JSON.stringify({ event, context: ctx, action: KEY, device: DEVICE,
			payload: { controller: "Keypad", coordinates: { column: columns.get(ctx) % 5, row: Math.floor(columns.get(ctx) / 5) % 3 }, isInMultiAction: false, settings, state: 0 } }));
	};
	const titles = (ctx, since = 0) => log.filter((e) => e.t >= since && e.msg.event === "setTitle" && e.msg.context === ctx).map((e) => e.msg.payload.title);

	return {
		log, stderr,
		appear: (ctx, settings) => send("willAppear", ctx, settings),
		disappear: (ctx, settings) => send("willDisappear", ctx, settings),
		settings: (ctx, settings) => send("didReceiveSettings", ctx, settings),
		press: async (ctx, settings, holdMs = 0) => { send("keyDown", ctx, settings); if (holdMs) await sleep(holdMs); send("keyUp", ctx, settings); },
		/** Fetches of /api/v1/key so far, as the bearer tokens sent. */
		fetches: () => stderr.join("").split("\n").filter((l) => l.startsWith("[openrouter] /api/v1/key ")).map((l) => l.split(" ")[2] ?? ""),
		titles,
		/** The first non-loading title for ctx after `since`. */
		title: async (ctx, { since = 0, timeout = 10_000 } = {}) => {
			const end = Date.now() + timeout;
			while (Date.now() < end) {
				const hit = titles(ctx, since).find((x) => !x.endsWith("…"));
				if (hit !== undefined) return hit;
				await sleep(30);
			}
			return undefined;
		},
		waitFor: async (pred, { since = 0, timeout = 5_000 } = {}) => {
			const end = Date.now() + timeout;
			while (Date.now() < end) {
				const hit = log.find((e) => e.t >= since && pred(e.msg));
				if (hit) return hit.msg;
				await sleep(30);
			}
			return undefined;
		},
		stop: () => { proc.kill(); wss.close(); }
	};
}

// ---------------------------------------------------------------- Phase A: English
console.log("\n=== Phase A: English, OpenRouter via the API stub ===");
{
	const h = await startHost();
	check("A1 plugin registers over WebSocket", true);

	let t0 = Date.now();
	h.appear("lim", { apiKey: "sk-or-limited", label: "A" });
	h.appear("unl", { apiKey: "sk-or-unlimited", label: "B" });
	const lim = await h.title("lim", { since: t0 });
	check("A2 capped key: label, remaining credit, today's spend", lim === "A\n$7.50 left\nday $0.42", show(lim));
	const unl = await h.title("unl", { since: t0 });
	check("A3 uncapped key (limit null): this month's and today's spend, never '$0 left' or '0%'", unl === "B\nmo $15.68\nday <$0.01", show(unl));
	check("A3b the first title while loading is '<label>\\n…'", h.titles("lim", t0)[0] === "A\n…", show(h.titles("lim", t0)[0]));

	t0 = Date.now();
	h.appear("all", { apiKey: "sk-or-limited", label: "A", format: "{{rem}}/{{lim}} {{pct}}%\n{{reset}} w{{week}} m{{month}}\n{{used}} {{nope}}" });
	const all = await h.title("all", { since: t0 });
	check("A4 custom format: every variable on a capped key (unknown names left as written)", all === "$7.50/$10.00 25%\nweekly w$2.50 m$9.87\n$42.12 {{nope}}", show(all));

	t0 = Date.now();
	h.appear("all2", { apiKey: "sk-or-unlimited", format: "{{label}}\n{{rem}}|{{lim}}|{{pct}}|{{reset}}|{{used}}" });
	const all2 = await h.title("all2", { since: t0 });
	check("A5 custom format on an uncapped key: ∞ / - instead of zeros; empty label line dropped", all2 === "∞|∞|-|-|$123", show(all2));

	t0 = Date.now();
	h.appear("old", { apiKey: "sk-or-old", label: "O" });
	const old = await h.title("old", { since: t0 });
	check("A6 reply without limit_remaining: remaining = limit − usage", old === "O\n$3.00 left\nday $0", show(old));

	t0 = Date.now();
	h.appear("trim", { apiKey: "  sk-or-limited \n" });
	const trim = await h.title("trim", { since: t0 });
	check("A7 key with surrounding spaces is trimmed before sending; no label → no label line", trim === "$7.50 left\nday $0.42" && !h.fetches().some((k) => k !== k.trim()), show(trim));

	const before = h.fetches().length;
	t0 = Date.now();
	h.appear("bad", { apiKey: "sk-or-wrong", label: "A" });
	h.appear("badf", { apiKey: "sk-or-wrong", label: "A", errorFmt: "{{label}}: ERR {{err}}" });
	h.appear("rate", { apiKey: "sk-or-rate", label: "A" });
	h.appear("garb", { apiKey: "sk-or-garbage", label: "A" });
	h.appear("net", { apiKey: "sk-or-net", label: "A" });
	h.appear("none", { label: "A" });
	const [bad, badf, rate, garb, net, none] = await Promise.all(["bad", "badf", "rate", "garb", "net", "none"].map((c) => h.title(c, { since: t0 })));
	check("A8 401 → 'Bad key'", bad === "A\nBad key", show(bad));
	check("A9 custom error format", badf === "A: ERR Bad key", show(badf));
	check("A10 429 → 'Rate limit', unexpected body → 'ERR DATA', network failure → 'Offline'",
		rate === "A\nRate limit" && garb === "A\nERR DATA" && net === "A\nOffline", `${show(rate)} ${show(garb)} ${show(net)}`);
	await sleep(300);
	check("A11 no API key → 'No key' without calling the API", none === "A\nNo key" && h.fetches().length === before + 5, `${show(none)} fetches=${h.fetches().length - before}`);

	// Label / format changes re-render the last reply; only a new key fetches again.
	let n = h.fetches().length;
	t0 = Date.now();
	h.settings("lim", { apiKey: "sk-or-limited", label: "Main", format: "{{label}} {{pct}}%" });
	const relabel = await h.title("lim", { since: t0 });
	await sleep(300);
	check("A12 label / format change re-renders without a new request", relabel === "Main 25%" && h.fetches().length === n, `${show(relabel)} new fetches=${h.fetches().length - n}`);

	t0 = Date.now();
	h.settings("lim", { apiKey: "sk-or-unlimited", label: "Main" });
	const rekey = await h.title("lim", { since: t0 });
	check("A13 a different API key is fetched at once", rekey === "Main\nmo $15.68\nday <$0.01" && h.fetches().at(-1) === "sk-or-unlimited", show(rekey));

	// A slow reply for a key that was replaced meanwhile must not overwrite the newer one.
	t0 = Date.now();
	h.appear("race", { apiKey: "sk-or-slow", label: "R" });
	await sleep(200);
	h.settings("race", { apiKey: "sk-or-limited", label: "R" });
	await sleep(2000);
	const raceTitles = h.titles("race", t0).filter((x) => !x.endsWith("…"));
	check("A14 a slow reply for a replaced key is dropped", raceTitles.length > 0 && raceTitles.every((x) => x === "R\n$7.50 left\nday $0.42"), JSON.stringify(raceTitles));

	n = h.fetches().length;
	t0 = Date.now();
	await h.press("unl", { apiKey: "sk-or-unlimited", label: "B" });
	const pressed = await h.title("unl", { since: t0 });
	check("A15 press refreshes", pressed === "B\nmo $15.68\nday <$0.01" && h.fetches().length === n + 1, `fetches=${h.fetches().length - n}`);

	t0 = Date.now();
	await h.press("bad", { apiKey: "sk-or-wrong", label: "A" });
	const alert = await h.waitFor((m) => m.event === "showAlert" && m.context === "bad", { since: t0 });
	const okAlert = await h.waitFor((m) => m.event === "showAlert" && m.context === "unl", { since: 0, timeout: 300 });
	check("A16 press on a failing key shows the alert; a working key does not", !!alert && !okAlert);

	t0 = Date.now();
	await h.press("lim", { apiKey: "sk-or-unlimited", label: "Main" }, 700);
	const url = await h.waitFor((m) => m.event === "openUrl", { since: t0 });
	check("A17 hold opens the OpenRouter activity page", url?.payload?.url === "https://openrouter.ai/activity", url?.payload?.url ?? "no openUrl");

	h.disappear("lim", { apiKey: "sk-or-unlimited", label: "Main" });
	n = h.fetches().length;
	t0 = Date.now();
	h.settings("lim", { apiKey: "sk-or-limited", label: "Main" });
	await sleep(500);
	check("A18 a key that left the deck is no longer updated", h.titles("lim", t0).length === 0 && h.fetches().length === n);

	h.stop();
	await sleep(300);
	const logText = pluginLog();
	check("A19 the plugin log has neither API keys nor response bodies",
		logText.length > 0 && !/sk-or-/.test(logText) && !logText.includes("e2e-body-must-not-be-logged"), `log ${logText.length} chars`);
}
{
	const html = readFileSync(path.join(SOURCE_PLUGIN_DIR, "ui", "key.html"), "utf8");
	const remote = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]).filter((s) => /^(https?:)?\/\//.test(s));
	check("A20 the settings page loads no remote scripts", remote.length === 0, remote.join(", "));
	const vars = ["label", "rem", "lim", "pct", "reset", "day", "week", "month", "used", "err"];
	check("A21 the settings page documents every template variable", vars.every((v) => html.includes(`{{${v}}}`)));
}

// ---------------------------------------------------------------- Phase B: Japanese
console.log("\n=== Phase B: Stream Deck language = ja ===");
{
	const h = await startHost({ language: "ja" });
	const t0 = Date.now();
	h.appear("jl", { apiKey: "sk-or-limited", label: "A" });
	h.appear("ju", { apiKey: "sk-or-unlimited", label: "B" });
	h.appear("jr", { apiKey: "sk-or-limited", format: "{{reset}}" });
	h.appear("jb", { apiKey: "sk-or-wrong", label: "A" });
	h.appear("jn", { label: "A" });
	const [jl, ju, jr, jb, jn] = await Promise.all(["jl", "ju", "jr", "jb", "jn"].map((c) => h.title(c, { since: t0 })));
	check("B1 ja: capped key → 残 / 今日", jl === "A\n残 $7.50\n今日 $0.42", show(jl));
	check("B2 ja: uncapped key → 今月 / 今日", ju === "B\n今月 $15.68\n今日 <$0.01", show(ju));
	check("B3 ja: reset period is Japanese", jr === "毎週", show(jr));
	check("B4 ja: errors are Japanese", jb === "A\nキー無効" && jn === "A\nキー未設定", `${show(jb)} ${show(jn)}`);
	h.stop();
}

// ---------------------------------------------------------------- Phase R: the real API (opt-in)
if (process.env.E2E_OPENROUTER_KEY) {
	console.log("\n=== Phase R: real openrouter.ai with E2E_OPENROUTER_KEY ===");
	const h = await startHost({ mock: false });
	const t0 = Date.now();
	h.appear("R0", { apiKey: process.env.E2E_OPENROUTER_KEY, label: "R" });
	h.appear("R1", { apiKey: process.env.E2E_OPENROUTER_KEY, format: "{{lim}}|{{rem}}|{{pct}}|{{day}}|{{week}}|{{month}}|{{used}}" });
	const [r0, r1] = await Promise.all(["R0", "R1"].map((c) => h.title(c, { since: t0, timeout: 20_000 })));
	const money = String.raw`(∞|\$0|<\$0\.01|\$[\d,]+(\.\d\d)?)`;
	check("R1 real key: the built-in title shows amounts", !!r0 && new RegExp(String.raw`^R\n(${money} left|mo ${money})\nday ${money}$`).test(r0), show(r0));
	check("R2 real key: every amount variable is filled", !!r1 && new RegExp(String.raw`^${money}\|${money}\|(\d+|-)(\|${money}){4}$`).test(r1), show(r1));
	h.stop();
	await sleep(300);
	check("R3 the plugin log does not contain the real key", !pluginLog().includes(process.env.E2E_OPENROUTER_KEY));
}

writeFileSync(new URL("results.txt", OUT), transcript.join("\n") + "\n");
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
