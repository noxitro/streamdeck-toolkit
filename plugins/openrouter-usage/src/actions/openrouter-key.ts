import streamDeck, {
	action,
	type DidReceiveSettingsEvent,
	type KeyAction,
	type KeyDownEvent,
	type KeyUpEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent
} from "@elgato/streamdeck";

import { fill, usageVars } from "../lib/format";
import { t } from "../lib/i18n";
import { type FetchResult, fetchKeyUsage } from "../lib/openrouter";

export type KeySettings = {
	apiKey?: string;
	label?: string;
	/** Title template; blank = the built-in one (remaining credit when the key has a cap, this month's spend otherwise). */
	format?: string;
	errorFmt?: string;
	/** Seconds between fetches (30–300). */
	interval?: string | number;
};

export const ACTIVITY_URL = "https://openrouter.ai/activity";
const LONG_PRESS_MS = 600;
const DEFAULT_INTERVAL_S = 60;
const MIN_INTERVAL_S = 30;
const MAX_INTERVAL_S = 300;

type Instance = {
	action: KeyAction<KeySettings>;
	settings: KeySettings;
	timer?: ReturnType<typeof setInterval>;
	/** Bumped on every fetch; a reply is shown only if no newer fetch started (e.g. after a key change). */
	seq: number;
	last?: FetchResult;
};

export function intervalMs(settings: KeySettings): number {
	const s = Number.parseInt(String(settings.interval ?? ""), 10);
	const sec = Number.isNaN(s) ? DEFAULT_INTERVAL_S : Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, s));
	return sec * 1000;
}

/** One key = one OpenRouter API key. Press: refresh. Hold: open the activity page. */
@action({ UUID: "com.noxitro.openrouterusage.key" })
export class OpenRouterKeyAction extends SingletonAction<KeySettings> {
	private readonly instances = new Map<string, Instance>();
	private readonly pressedAt = new Map<string, number>();

	override async onWillAppear(ev: WillAppearEvent<KeySettings>): Promise<void> {
		if (!ev.action.isKey()) return;
		this.stop(ev.action.id);
		const inst: Instance = { action: ev.action, settings: ev.payload.settings, seq: 0 };
		this.instances.set(ev.action.id, inst);
		this.schedule(inst);
		await this.render(inst); // "…" until the first reply
		await this.refresh(inst);
	}

	override onWillDisappear(ev: WillDisappearEvent<KeySettings>): void {
		this.stop(ev.action.id);
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<KeySettings>): Promise<void> {
		const inst = this.instances.get(ev.action.id);
		if (!inst) return;
		const before = inst.settings;
		inst.settings = ev.payload.settings;
		if (intervalMs(before) !== intervalMs(inst.settings)) this.schedule(inst);
		// Only a different key needs a new fetch; label and format changes re-render the last reply.
		if (apiKeyOf(before) !== apiKeyOf(inst.settings) || !inst.last) await this.refresh(inst);
		else await this.render(inst);
	}

	override onKeyDown(ev: KeyDownEvent<KeySettings>): void {
		this.pressedAt.set(ev.action.id, Date.now());
	}

	override async onKeyUp(ev: KeyUpEvent<KeySettings>): Promise<void> {
		const held = Date.now() - (this.pressedAt.get(ev.action.id) ?? Date.now());
		this.pressedAt.delete(ev.action.id);
		if (held >= LONG_PRESS_MS) {
			await streamDeck.system.openUrl(ACTIVITY_URL);
			return;
		}
		const inst = this.instances.get(ev.action.id);
		if (!inst) return;
		inst.settings = ev.payload.settings;
		this.schedule(inst); // the next automatic fetch counts from this press
		await this.refresh(inst);
		if (!inst.last?.ok) await ev.action.showAlert();
	}

	private schedule(inst: Instance): void {
		if (inst.timer) clearInterval(inst.timer);
		inst.timer = setInterval(() => void this.refresh(inst), intervalMs(inst.settings));
	}

	private stop(id: string): void {
		const inst = this.instances.get(id);
		if (inst?.timer) clearInterval(inst.timer);
		this.instances.delete(id);
	}

	private async refresh(inst: Instance): Promise<void> {
		const seq = ++inst.seq;
		const apiKey = apiKeyOf(inst.settings);
		const result: FetchResult = apiKey ? await fetchKeyUsage(apiKey) : { ok: false, error: "NOKEY" };
		if (seq !== inst.seq || this.instances.get(inst.action.id) !== inst) return; // superseded or gone
		if (!result.ok && result.error !== "NOKEY") streamDeck.logger.warn(`OpenRouter /key failed: ${result.error}`);
		inst.last = result;
		await this.render(inst);
	}

	private async render(inst: Instance): Promise<void> {
		const label = (inst.settings.label ?? "").trim();
		const last = inst.last;
		let title: string;
		if (!last) {
			title = fill("{{label}}\n…", { label });
		} else if (last.ok) {
			const custom = inst.settings.format?.trim() ? inst.settings.format : undefined;
			const template = custom ?? t(last.data.limit === null ? "format.noLimit" : "format.limit");
			const reset = last.data.limitReset ? t(`reset.${last.data.limitReset}`) : "-";
			title = fill(template, usageVars(label, last.data, reset));
		} else {
			const template = inst.settings.errorFmt?.trim() ? inst.settings.errorFmt : t("format.error");
			title = fill(template, { label, err: errorText(last.error) });
		}
		try {
			await inst.action.setTitle(title);
		} catch (e) {
			streamDeck.logger.error(`setTitle failed: ${String(e)}`);
		}
	}
}

function apiKeyOf(settings: KeySettings): string {
	return (settings.apiKey ?? "").trim();
}

function errorText(code: string): string {
	switch (code) {
		case "NOKEY":
			return t("err.noKey");
		case "401":
			return t("err.auth");
		case "NET":
			return t("err.net");
		case "429":
			return t("err.rate");
		default:
			return `ERR ${code}`;
	}
}
