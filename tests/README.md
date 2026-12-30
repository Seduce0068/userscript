---
type: Reference
title: "Open Filter 回帰テスト"
description: "ユーザースクリプトのメタデータ・静的検証と、Chromium/Firefox を使った機能・安全対策の回帰テスト。"
tags:
  - userscript
  - testing
  - playwright
  - ci
generated:
  by: DeepSeek Harness
  at: "2026-11-14T22:55:00+09:00"
---

## 概要

ユーザースクリプトの回帰テストです。CI（`.github/workflows/userscript-tests.yml`）とローカルの両方で実行できます。

- `check-userscript.mjs`: `openFilter.js` のメタデータ・`@version` と
  `VERSION` の一致・`@grant`/`@connect`・禁止パターンの静的検証
- `check-gas.mjs`: `gas/Code.gs` の構文・`doGet`/`doPost`・マニフェストの検証
- `check-gemini-task.mjs`: `gemini-default-task.user.js` のメタデータ・構文・
  必須実装の静的検証
- `check-gemini-swipe-menu.mjs`: `gemini-swipe-menu.user.js` のメタデータ・構文・
  左右スワイプ開閉・誤爆防止ガード・二重注入防止の DOM テスト
- `check-gemini-safe-auto-approve.mjs`: `gemini-safe-auto-approve.user.js` の
  確認カード境界・可視性・再検証・誤爆防止の DOM テスト
- `check-google-ai-overview.mjs`: `google-hide-ai-overview.user.js` の
  メタデータ・構文・必須実装の静的検証
- `run.cjs`: 歯車UI、ピッカー、ルール、エクスポートなどの機能回帰
- `safety.cjs`: データ保全、CSP、同期、保護サイト、動的追従、a11yなど安全対策の回帰
- `x-video-swipe-blocker.cjs`: `x-video-swipe-blocker.user.js` のスワイプ遮断の機能回帰
- `check-nicovideo.mjs`: `nicovideo-mobile-ui.js` のメタデータ・構文・静的不変条件の検証
- `google-ai-overview.firefox.cjs` / `gemini-default-task.ui.cjs`:
  Firefox とローカル fixture による UI 回帰
- `*-mcp.cjs`: Firefox DevTools MCP 経由の UI 回帰（`npm test` は gemini のみ）
- `*.live.cjs`: ログイン済みプロファイルを使う任意実行（CI 対象外）

## 実行方法

```bash
npm install
npx playwright install chromium firefox
npm test
```

`npm test` は `npm run typecheck` と `npm run build:check` を先に実行し、
TypeScript ソースから生成した配布用 `.js` が最新かどうかも確認します。

個別実行:

```bash
npm run test:check
npm run test:feature
npm run test:safety
npm run test:x-swipe
npm run test:nicovideo
```

## 注意

- テストはローカルHTTPサーバとPlaywrightのヘッドレスブラウザを使います。外部ネットワークへは接続しません。
- 固定 sleep ではなく、DOM 状態・保存状態・リクエスト発行の条件待ちを使います。
  製品側の時間窓（例: クリック抑制 400ms、動的追従の 1500ms ガード）だけは
  経過時間を条件にして待ちます。
- 判定が 1 件も無い場合と、FAIL が 1 件以上ある場合は終了コード 1 にします。
- 静的チェック（`check-userscript.mjs` / `check-gas.mjs` /
  `check-gemini-task.mjs` / `check-gemini-swipe-menu.mjs` /
  `check-gemini-safe-auto-approve.mjs` / `check-google-ai-overview.mjs` /
  `check-nicovideo.mjs`）はブラウザを使いません。
- スクリーンショットはOSの一時ディレクトリ（`openfilter-tests`）へ保存します。
- 実機Violentmonkey固有の挙動（CSP下の`GM_addStyle`、注入モード）はこのテストの対象外です。
