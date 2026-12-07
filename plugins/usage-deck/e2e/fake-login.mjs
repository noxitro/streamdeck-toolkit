// Stand-in for the console window the plugin opens to sign in (run by the plugin via USAGE_DECK_LOGIN_RUNNER
// instead of `cmd /c start … <script>-login.bat`), so no E2E run ever opens a window or starts a real login.
// Each invocation is appended to FAKE_LOGIN_LOG as JSON. After FAKE_LOGIN_DELAY_MS (the "window" stays open that
// long) it creates FAKE_LOGIN_MARKER, which makes e2e/fake-claude.mjs and e2e/fake-gh.mjs answer as signed in.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";

const [script, ...args] = process.argv.slice(2);
const hasEnv = (name) => Object.keys(process.env).some((k) => k.toUpperCase() === name);
appendFileSync(
	process.env.FAKE_LOGIN_LOG,
	JSON.stringify({
		script,
		args,
		cwd: process.cwd(),
		// The script the plugin names must exist where it would run it.
		exists: existsSync(path.join(process.cwd(), script)),
		claude: process.env.USAGE_DECK_CLAUDE ?? null,
		intro: process.env.USAGE_DECK_MSG_INTRO ?? null,
		missing: process.env.USAGE_DECK_MSG_MISSING ?? null,
		failed: process.env.USAGE_DECK_MSG_FAILED ?? null,
		done: process.env.USAGE_DECK_MSG_DONE ?? null,
		hasApiKey: hasEnv("ANTHROPIC_API_KEY"),
		hasAuthToken: hasEnv("ANTHROPIC_AUTH_TOKEN"),
		hasOauthToken: hasEnv("CLAUDE_CODE_OAUTH_TOKEN")
	}) + "\n"
);
setTimeout(() => {
	writeFileSync(process.env.FAKE_LOGIN_MARKER, "");
	process.exit(0);
}, Number(process.env.FAKE_LOGIN_DELAY_MS) || 0);
