---
type: Reference
title: "userscript インストールURL"
description: "Violentmonkey の URL からインストールに使う配布 URL の一覧。"
tags:
  - userscript
  - violentmonkey
  - install
generated:
  by: DeepSeek Harness
  at: "2026-11-29T16:08:00+09:00"
---

## TypeScript からの生成

配布用 `.js` は直接編集せず、`src/userscripts/` の `.ts` と `.meta.txt` から生成します。

```bash
npm install
npm run build
npm run build:check
npm run typecheck
```

`npm run build` は TypeScript を esbuild でトランスパイルし、Userscript メタデータを
先頭に付けてルートの配布ファイルへ書き出します。`build:check` は生成物と
ソースの一致を確認し、`npm test` の先頭で自動実行されます。

`src/userscripts/` 配下の全 13 ファイルは `@ts-nocheck` なしで
`npm run typecheck`（`tsc --noEmit`）の型チェック対象です。

## Violentmonkey の URL からインストール

Violentmonkey のダッシュボードで「URL からインストール」を選び、
スクリプト本体の raw URL を貼り付ける。

`nicovideo-mobile-ui.js` の場合は次を使う。

```text
https://raw.githubusercontent.com/Seduce0068/userscript/master/nicovideo-mobile-ui.js
```

メタデータの `@downloadURL` は `github.com/.../raw/master/...` 形式で
302 リダイレクトを経由する。上記の `raw.githubusercontent.com` 直接の
URL の方が更新チェックが安定するため推奨する。両方とも最新版
（`@version 1.3.17`）を返すことを確認済み。

## 他のスクリプト

```text
https://raw.githubusercontent.com/Seduce0068/userscript/master/openFilter.js
https://gist.githubusercontent.com/Seduce0068/8f7ecc7cd0c8728250880f29928eb35f/raw/openFilter.user.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/Force%20PWA%20Everywhere.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/Android%20DevTools%20%26%20Hardened%20Log%20Export.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/globalfontchangeer-2.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/twitterTool.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/x-video-swipe-blocker.user.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/youtube-shorts-blocker.user.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/nicovideo-shorts-blocker.user.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/gemini-default-task.user.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/gemini-safe-auto-approve.user.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/gemini-swipe-menu.user.js
https://raw.githubusercontent.com/Seduce0068/userscript/master/google-hide-ai-overview.user.js
```

`openFilter.js` は GitHub ではなく Gist で配布されているため、
2 行目の Gist URL を使う。GitHub の `openFilter.js` はリポジトリ内
のソースで、インストール用ではない。

## ライセンス

`AGPL-3.0-or-later`（[LICENSE](LICENSE) を参照）。
