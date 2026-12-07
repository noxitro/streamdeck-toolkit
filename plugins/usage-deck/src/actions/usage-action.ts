import streamDeck, {
	type DidReceiveSettingsEvent,
	type KeyAction,
	type KeyDownEvent,
	type KeyUpEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent
} from "@elgato/streamdeck";
import type { JsonObject } from "@elgato/utils";

import { t } from "../lib/i18n";
import { canOpenLogin, loginClosedAt, type LoginRequest, openLogin } from "../lib/login";
import type { FetchError, Poller, Snapshot } from "../lib/poller";
import { type KeyFace, renderKey } from "../lib/render";

const LONG_PRESS_MS = 600;

type Instance<S extends JsonObject> = { action: KeyAction<S>; settings: S; unsubscribe: () => void };

/**
 * A key that shows one metric from a shared {@link Poller}.
 * Press: refresh and, if the provider turns out to need a login, open its login script.
 * Hold: open the provider's usage page.
 */
export abstract class UsageAction<T, S extends JsonObject> extends SingletonAction<S> {
	private readonly instances = new Map<string, Instance<S>>();
	private readonly pressedAt = new Map<string, number>();

	protected abstract readonly poller: Poller<T>;
	protected abstract readonly usageUrl: string;
	protected abstract face(snapshot: Snapshot<T>, settings: S): KeyFace;
	/** Called on every poller update (once per visible key; implementations dedupe). */
	protected snapshotChanged(_snapshot: Snapshot<T>): void {}
	/** The login script that fixes `error`, or undefined when signing in isn't what it needs. */
	protected loginFor(_error: FetchError): LoginRequest | undefined {
		return undefined;
	}

	/** The key face for an error with nothing older to show, with a hint when a press would open the login. */
	protected errorFace(label: string, error: FetchError): KeyFace {
		return { label, value: t(error.short, error.vars), sub: this.loginHint(error), level: "error" };
	}

	/** "Press to sign in" when a press would open the login that fixes `error`. */
	private loginHint(error: FetchError | undefined): string | undefined {
		return error && canOpenLogin() && this.loginFor(error) ? t("sub.pressLogin") : undefined;
	}

	/** Re-render every key from cached data (reset countdowns change without a fetch). */
	rerenderAll(): void {
		for (const inst of this.instances.values()) void this.render(inst);
	}

	override onWillAppear(ev: WillAppearEvent<S>): void {
		if (!ev.action.isKey()) return;
		this.instances.get(ev.action.id)?.unsubscribe();
		const inst: Instance<S> = { action: ev.action, settings: ev.payload.settings, unsubscribe: () => {} };
		this.instances.set(ev.action.id, inst);
		inst.unsubscribe = this.poller.subscribe((snapshot) => {
			this.snapshotChanged(snapshot);
			void this.render(inst);
		});
	}

	override onWillDisappear(ev: WillDisappearEvent<S>): void {
		this.instances.get(ev.action.id)?.unsubscribe();
		this.instances.delete(ev.action.id);
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<S>): void {
		const inst = this.instances.get(ev.action.id);
		if (!inst) return;
		inst.settings = ev.payload.settings;
		void this.render(inst);
	}

	override onKeyDown(ev: KeyDownEvent<S>): void {
		this.pressedAt.set(ev.action.id, Date.now());
	}

	override async onKeyUp(ev: KeyUpEvent<S>): Promise<void> {
		const held = Date.now() - (this.pressedAt.get(ev.action.id) ?? Date.now());
		this.pressedAt.delete(ev.action.id);
		if (held >= LONG_PRESS_MS) {
			await streamDeck.system.openUrl(this.usageUrl);
			return;
		}
		// Refresh first: the login may have been done elsewhere since the last poll.
		await this.poller.refresh();
		const { error, startedAt } = this.poller.current;
		if (!error) return;
		const login = this.loginFor(error);
		// This result comes from a fetch that started before that login's window closed, so it may predate the
		// sign-in. The window's own refetch shows the outcome; opening another one would ask to sign in twice.
		if (login && startedAt !== undefined && startedAt < loginClosedAt(login.script)) return;
		// When the login window closes, fetch again (after any fetch that started before the sign-in).
		const result = login ? await openLogin(login, () => void this.poller.refetch()) : "unavailable";
		if (result === "unavailable") await ev.action.showAlert();
	}

	private async render(inst: Instance<S>): Promise<void> {
		try {
			const snapshot = this.poller.current;
			const face = this.face(snapshot, inst.settings);
			// Older values still on the key (with the stale dot): say in the bottom line that a press signs in.
			const hint = snapshot.data ? this.loginHint(snapshot.error) : undefined;
			await inst.action.setImage(renderKey(hint ? { ...face, sub: hint } : face));
		} catch (e) {
			streamDeck.logger.error(`render failed: ${String(e)}`);
		}
	}
}
