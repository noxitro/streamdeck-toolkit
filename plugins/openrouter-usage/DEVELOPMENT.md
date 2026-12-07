# OpenRouter Usage 開発ガイド

利用者向けの説明は [README.md](README.md)、リポジトリ全体の決まり(プラグインの追加、リリースの流れ)は[リポジトリの開発ガイド](../../DEVELOPMENT.md)を見てください。

## よく使うコマンド

コマンドはすべて `plugins/openrouter-usage` で実行します。

```bash
npm install
npm run link         # 初回のみ: 開発フォルダを Stream Deck に登録(パッケージ版とは同時に入れられません)
npm run watch        # 変更のたびにビルドしてプラグインを再起動
npm run check        # 版数の一致・型チェック・ビルド・manifest 検証
npm run e2e          # ビルドして E2E テストを実行
npm run pack         # → dist/com.noxitro.openrouterusage.streamDeckPlugin(ビルドと検証込み)
```

版数とリリースの扱いは Usage Deck と同じです(`package.json` の `version` だけを管理し、`npm run release -- patch` でタグ `openrouter-usage-vX.Y.Z` を作る)。

## 構成

| パス | 役割 |
| --- | --- |
| `src/plugin.ts` | エントリポイント。アクションの登録と接続 |
| `src/actions/openrouter-key.ts` | キー1つ分の処理。表示中のキーごとのタイマー、押下で更新、長押しで Activity ページ、設定変更時の再取得 |
| `src/lib/openrouter.ts` | `GET /api/v1/key` の取得と応答の読み取り |
| `src/lib/format.ts` | 金額の書式、テンプレート変数、`{{name}}` の置き換え |
| `com.noxitro.openrouterusage.sdPlugin/` | manifest・翻訳(`en.json` / `ja.json`)・設定画面(`ui/`)・アイコン |
| `com.noxitro.openrouterusage.sdPlugin/ui/vendor/` | Usage Deck と同じ sdpi-components v4.0.1(MIT)。CDN からは読み込みません |
| `scripts/` | 版数の同期とパッケージ作成(Usage Deck のものを流用) |
| `e2e/` | E2E テスト |

## OpenRouter の取得方法

- `GET https://openrouter.ai/api/v1/key` を、キーの設定にある API キーで呼びます。通常のキーで使え、課金はありません。
- 使う項目は `limit`、`limit_remaining`、`limit_reset`、`usage`、`usage_daily`、`usage_weekly`、`usage_monthly` です。
- 上限のないキーでは `limit` と `limit_remaining` が `null` になります。このとき残りと上限は `∞`、使用率は `-` と表示し、既定の表示を「今月・今日」に切り替えます。
- `limit_remaining` がない応答では、`limit - usage` で残りを出します。
- アカウント全体の `GET /api/v1/credits` は管理用キーが必要なので使っていません。
- 取得は表示中のキーごとに30〜300秒間隔(既定60秒)です。押したときは、その時点から間隔を数え直します。
- 取得中にキーが変わった場合、古い応答は表示しません(連番で判定)。ラベルや表示形式だけの変更では再取得せず、最後の応答で表示し直します。

## 表示言語

- 既定の表示形式、リセット周期、エラーの文言は `com.noxitro.openrouterusage.sdPlugin/{en,ja}.json` の `Localization` にあり、`src/lib/i18n.ts` の `t()` で引きます。
- 設定画面の文字列は `ui/i18n.js` にあります(Usage Deck と同じ仕組み)。ブラウザで確認するときは URL に `?lang=ja` を付けます。

## E2E テスト

`npm run e2e` は、ビルド済みの `bin/plugin.js` を、SDK と同じ WebSocket プロトコルで話す偽の Stream Deck(`e2e/harness.mjs`)に対して起動します。openrouter.ai は `e2e/mock-openrouter.mjs` が差し替えるので、アカウントもネットワークも使いません。結果は `e2e/out/results.txt` にも書きます。

- **Phase A**: 上限あり・なし、`limit_remaining` のない応答、全変数、キーの前後の空白、ラベル空欄、401 / 429 / 想定外の応答 / 通信エラー / キー未設定、設定変更(再取得するか)、遅い応答の破棄、押下・長押し、キーを外した後、ログに API キーと応答本文が出ないこと、設定画面が外部スクリプトを読まないこと
- **Phase B**: Stream Deck の言語を `ja` にして、日本語の表示を確認
- **オプトイン**: `E2E_OPENROUTER_KEY` に API キーを入れると、本物の openrouter.ai で取得して表示を確かめます(読み取りのみ。CI では使いません)。シェルに `OPENROUTER_API_KEY` があっても使いません。
