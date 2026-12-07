import streamDeck from "@elgato/streamdeck";

import { type ClaudeSettings, fetchClaudeUsage } from "./claude";
import { claudeExecutable, cliEnv } from "./claude-cli";
import { fetchGitHubUsage, type GitHubAuth } from "./github";
import type { LoginRequest } from "./login";
import { type FetchError, Poller } from "./poller";

/** Plugin-wide settings, edited from any key's property inspector. Stored locally by Stream Deck. */
export type GlobalSettings = ClaudeSettings & GitHubAuth;

/** Settings written by earlier versions that are no longer used; removed from storage on startup. */
const RETIRED_KEYS = ["claudeSource", "claudeSessionKey"];

let globals: GlobalSettings = {};
let markReady!: () => void;
// Keys can appear before global settings arrive; hold the first fetch until they do.
const ready = new Promise<void>((resolve) => (markReady = resolve));

// Each poll starts the Claude Code CLI (~2 s, ~400 MB briefly) and the usage endpoint is rate limited,
// so poll every 5 minutes and allow a manual refresh at most once a minute.
export const claudePoller = new Poller("claude", () => ready.then(() => fetchClaudeUsage(globals)), 5 * 60_000, 60_000);
// GitHub billing data is only updated a few times an hour.
export const githubPoller = new Poller("github", () => ready.then(() => fetchGitHubUsage(globals)), 15 * 60_000);

export async function initSources(): Promise<void> {
	streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => apply(ev.settings));
	const stored = (await streamDeck.settings.getGlobalSettings<GlobalSettings>()) ?? {};
	// Don't keep a claude.ai session key from the removed cookie source lying around in plain text.
	if (RETIRED_KEYS.some((k) => k in stored)) {
		const cleaned = Object.fromEntries(Object.entries(stored).filter(([k]) => !RETIRED_KEYS.includes(k))) as GlobalSettings;
		await streamDeck.settings.setGlobalSettings(cleaned);
		globals = cleaned;
	} else {
		globals = stored;
	}
	markReady();
}

function apply(next: GlobalSettings): void {
	const prev = globals;
	globals = next ?? {};
	if ((prev.claudePath ?? "") !== (globals.claudePath ?? "")) claudePoller.reset();
	const githubKey = (g: GlobalSettings) => JSON.stringify([g.githubToken ?? "", g.githubOrg ?? ""]);
	if (githubKey(prev) !== githubKey(globals)) githubPoller.reset();
}

/** The login script that fixes `error`, when signing the Claude Code CLI in is what it takes. */
export function claudeLoginFor(error: FetchError): LoginRequest | undefined {
	if (error.short !== "err.cliLogin") return undefined;
	return {
		script: "claude",
		// The same executable and the same cleaned environment as the polls, so the login lands where they look.
		env: async () => ({ ...cliEnv(), USAGE_DECK_CLAUDE: await claudeExecutable(globals.claudePath?.trim() || undefined) })
	};
}

/**
 * The login script that fixes `error`, when signing the GitHub CLI in is what it takes. Never with a token
 * typed into the settings (it can only be replaced there), nor with GH_TOKEN / GITHUB_TOKEN in the environment:
 * gh then answers with that token instead of its stored login, and refuses `gh auth login` / `refresh`.
 */
export function githubLoginFor(error: FetchError): LoginRequest | undefined {
	if (globals.githubToken?.trim() || process.env.GH_TOKEN || process.env.GITHUB_TOKEN) return undefined;
	switch (error.short) {
		case "err.noToken":
		case "err.auth":
			return { script: "github", args: ["login"] };
		case "err.needUserScope":
			return { script: "github", args: ["refresh"] };
		default:
			return undefined;
	}
}
