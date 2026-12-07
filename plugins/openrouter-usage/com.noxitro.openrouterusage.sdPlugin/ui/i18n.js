// Property inspector translations. `__MSG_key__` in labels/placeholders/option text is replaced with
// the string for the UI language (falls back to English); blocks marked data-lang="xx" are kept only
// for the matching language.
(() => {
	const LOCALES = {
		en: {
			apiKey: "API key",
			label: "Label",
			labelPlaceholder: "e.g. A (blank = none)",
			format: "Format",
			errorFmt: "Error format",
			formatPlaceholder: "blank = built-in",
			interval: "Refresh (s)",
			help: "Setup and variables"
		},
		ja: {
			apiKey: "API キー",
			label: "ラベル",
			labelPlaceholder: "例: A(空欄なら表示しない)",
			format: "表示形式",
			errorFmt: "エラー時の表示",
			formatPlaceholder: "空欄なら既定の表示",
			interval: "更新間隔(秒)",
			help: "設定方法と変数"
		}
	};

	// `?lang=ja` overrides detection (for previewing the page in a browser).
	const nav = (new URLSearchParams(location.search).get("lang") || navigator.language || "en").split("-")[0];
	const lang = nav in LOCALES ? nav : "en";
	const msg = (key) => LOCALES[lang][key] ?? LOCALES.en[key] ?? key;
	const replace = (s) => s.replace(/__MSG_([\w.]+)__/g, (_, key) => msg(key));

	// sdpi-components resolves __MSG_ in its own attributes from this table.
	window.SDPIComponents.i18n.locales = LOCALES;
	window.SDPIComponents.i18n.language = lang;

	const localize = (root) => {
		for (const el of root.querySelectorAll("[data-lang]")) if (el.dataset.lang !== lang) el.remove();
		for (const el of root.querySelectorAll("*")) {
			for (const { name, value } of [...el.attributes]) {
				if (value.includes("__MSG_")) el.setAttribute(name, replace(value));
			}
		}
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.includes("__MSG_")) n.nodeValue = replace(n.nodeValue);
	};
	document.documentElement.lang = lang;
	document.addEventListener("DOMContentLoaded", () => localize(document.body));
})();
