import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import streamDeck from "@elgato/streamdeck";

import { t } from "./i18n";

// Signing in needs a terminal the user can see and type into (a browser hand-off, a one-time code), which the
// plugin's own hidden process can't offer. So a press on a signed-out key opens one of the scripts shipped in
// <plugin>/login/ in a new console window. The plugin still never sees a credential: the CLIs store their own.

export type LoginRequest = {
	/** Which <plugin>/login/<script>-login.bat to open. */
	script: "claude" | "github";
	/** Fixed words only (never user input): they pass through cmd.exe. */
	args?: string[];
	/** Environment for the script. Resolved when the window opens; a rejection cancels it. */
	env?: () => Promise<NodeJS.ProcessEnv>;
};

export type LoginResult = "opened" | "already-open" | "unavailable";

/** bin/plugin.js → ../login/ */
const LOGIN_DIR = fileURLToPath(new URL("../login/", import.meta.url));

/** Test seam: a JS stand-in run with this Node instead of opening a console. Only the plugin's own environment can set it. */
const fakeRunner = () => process.env.USAGE_DECK_LOGIN_RUNNER;

/**
 * Whether a press can open a login window here. The scripts are Windows batch files, and cmd.exe can't use a
 * network (UNC) folder as its current directory (e.g. a redirected %APPDATA%): it would fall back to C:\Windows
 * and not find the script. There the key keeps the plain alert.
 */
export function canOpenLogin(): boolean {
	// Before the test seam, so E2E can run the plugin from a UNC path and see the guard work.
	if (/^[\\/]{2}/.test(LOGIN_DIR)) return false;
	return process.platform === "win32" || !!fakeRunner();
}

const open = new Set<string>();
const closedAt = new Map<string, number>();

/** When this script's window last closed, in performance.now() time (-Infinity if never). */
export function loginClosedAt(script: LoginRequest["script"]): number {
	return closedAt.get(script) ?? Number.NEGATIVE_INFINITY;
}

/**
 * Opens the login script in its own console window. `onClosed` runs when that window closes, signed in or not.
 * One window per script: pressing again while it is open does nothing.
 */
export async function openLogin(request: LoginRequest, onClosed: () => void): Promise<LoginResult> {
	if (!canOpenLogin()) return "unavailable";
	if (open.has(request.script)) return "already-open";
	open.add(request.script);
	const done = () => open.delete(request.script);
	try {
		const env = { ...((await request.env?.()) ?? process.env), ...messages(request.script) };
		const file = `${request.script}-login.bat`;
		const args = request.args ?? [];
		const fake = fakeRunner();
		const child = fake
			? spawn(process.execPath, [fake, file, ...args], { cwd: LOGIN_DIR, env, stdio: "ignore" })
			: // `start` gives the script a console window of its own; /wait keeps this cmd alive until that window closes.
				// The script is named relative to cwd, so no path has to survive cmd's quoting; the explicit ".\" because
				// cmd skips the current folder when NoDefaultCurrentDirectoryInExePath is set.
				spawn("cmd.exe", ["/d", "/c", "start", "Usage Deck", "/wait", "cmd.exe", "/d", "/c", `.\\${file}`, ...args], {
					cwd: LOGIN_DIR,
					env,
					stdio: "ignore",
					windowsHide: true
				});
		return await new Promise<LoginResult>((resolve) => {
			child.once("spawn", () => {
				streamDeck.logger.info(`[login] opened ${file}${args.length ? ` ${args.join(" ")}` : ""}`);
				resolve("opened");
			});
			child.once("error", (e) => {
				streamDeck.logger.warn(`[login] could not open ${file}: ${e.message}`);
				done();
				resolve("unavailable");
			});
			child.once("close", () => {
				if (!done()) return;
				closedAt.set(request.script, performance.now());
				onClosed();
			});
		});
	} catch (e) {
		streamDeck.logger.warn(`[login] could not open ${request.script}: ${String(e instanceof Error ? e.message : e)}`);
		done();
		return "unavailable";
	}
}

/**
 * The script's on-screen text in Stream Deck's language. Handed over as environment variables because a batch
 * file can't hold non-ASCII text reliably, while cmd prints a variable's value correctly in any code page.
 */
function messages(script: LoginRequest["script"]): NodeJS.ProcessEnv {
	return {
		USAGE_DECK_MSG_INTRO: t(`login.${script}.intro`),
		...(script === "github" && { USAGE_DECK_MSG_MISSING: t("login.github.missing") }),
		USAGE_DECK_MSG_FAILED: t("login.failed"),
		USAGE_DECK_MSG_DONE: t("login.done")
	};
}
