// Stand-in for the GitHub CLI (run by the plugin via USAGE_DECK_GH_CLI), so the checks never ask the real `gh`.
// FAKE_GH_MODE: token (signed in) | none (signed out until e2e/fake-login.mjs creates FAKE_LOGIN_MARKER)
import { existsSync } from "node:fs";

const signedIn = process.env.FAKE_GH_MODE === "token" || (!!process.env.FAKE_LOGIN_MARKER && existsSync(process.env.FAKE_LOGIN_MARKER));
if (process.argv.slice(2).join(" ") === "auth token" && signedIn) {
	process.stdout.write("gho_e2e_fake\n");
	process.exit(0);
}
process.exit(1);
