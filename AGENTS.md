---
type: Playbook
title: "userscript リポジトリ固有指示"
description: "Seduce0068/userscript の開発・ビルド・検証・配布ルール。"
tags:
  - custom-instructions
  - userscript
  - violentmonkey
  - playbook
generated:
  by: Gemini
  at: "2026-12-18T00:00:00+09:00"
---

## グローバル設定との関係

- 共通規約（markdownlint / OKF / 安全・レビュー規約）はグローバル
  `~/.agents/AGENTS.md` を継承する。
- 本ファイルは本リポジトリ固有の差分だけを記述する。
- グローバル TODO は `~/.config/opencode/todo.md`。複数プロジェクト横断の
  タスクはそこに置き、本プロジェクト固有のタスクは本リポジトリで管理する。
- 本ファイルとグローバルが矛盾する場合は、本ファイルの記述を優先する。

## スクリプト要件

- 配布用ユーザスクリプトは `src/userscripts/*.ts` と `src/userscripts/*.meta.txt`
  を正本とし、`npm run build` でリポジトリ直下の配布用 `.js` を生成する。
  直下の生成済み `.js` を直接編集しない。
- [Violentmonkey](https://violentmonkey.github.io) を前提にする。
- 修正時は同意なく機能を改ざんしない。
- エスケープと DOM 注入の安全性（ユーザー入力を `innerHTML` に流さない等）を
  確保する。
- コンソールログは操作が分かる最小限にし、ソース内フラグで制御する。
- 意図しない外部送信や破壊的操作を含めない。

## 検証コマンド・導線

変更後は必ず正本から再ビルドし、整合性とテストを確認する。

```bash
npm run typecheck     # TypeScript 型チェック
npm run build         # src/userscripts/*.ts -> 直下の配布用 .js を再生成
npm run build:check   # 生成済み .js が正本と完全一致することを検証
npm run test:check    # 静的検査・単体チェック（ブラウザ不要）
npm test              # build:check + test:check + Playwright E2E（CI と同等）
```

- `openFilter.js` を Gist へ反映する場合は `scripts/publish-openfilter-gist.sh`
  を使用する。
- 構成・一覧・インストールリンクは [README.md](README.md) を参照する。

## 環境

- 開発 OS: [Kubuntu](https://kubuntu.org)（Linux 向け手順を前提とする）
- PC ブラウザ: [Firefox](https://www.firefox.com/ja)
- スマホブラウザ: Android 版 [Microsoft Edge](https://www.microsoft.com/ja-jp/edge)
- スクリプトマネージャ: [Violentmonkey](https://violentmonkey.github.io)

## ブラウザ調査

- ブラウザ上の挙動調査には Firefox DevTools MCP を主に使う。Playwright は
  自動テスト専業とし、内部の詳細調査には使わない（2026-11-29 ユーザー明示）。
- 「押しても効かない」「候補が変な場所に出る」際は、DOM の有無だけでなく
  computed style と `getBoundingClientRect` / `transform` を確認する。サイト側の
  `position:fixed` / `absolute` と `transform` が 1 カラム化・zoom 補正で画面外へ
  飛ぶ事例が 2026-11-29 に発生した（共有パネル y=-1010、検索候補 x=3056 /
  translate(1515px, 210px)）。

## 配布と自動更新

- `@version` を上げた場合は `git push origin master` まで完了させる。未 push の
  コミットは GitHub raw に反映されず、Violentmonkey の自動更新が止まる
  （2026-11-29 実測）。
- GitHub raw は CDN キャッシュ（`max-age=300`）のため、push 直後は最大 5 分古い
  `@version` が返ることがある
  （[更新キャッシュの事例](https://github.com/Tampermonkey/tampermonkey/issues/242)）。
