import streamDeck from "@elgato/streamdeck";

/** Translates `key` from the `Localization` section of `<language>.json` (falls back to en.json). */
export function t(key: string): string {
	return streamDeck.i18n.t(key);
}
