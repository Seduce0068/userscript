---
type: Reference
title: "Open Filter 配布手順"
description: "openFilter.js を公開Gistで配布し、Violentmonkeyのインストール・自動更新を提供する手順。"
tags:
  - userscript
  - distribution
  - gist
  - violentmonkey
generated:
  by: DeepSeek Harness
  at: "2026-11-15T02:08:00+09:00"
---

## 配布先

- Gist: <https://gist.github.com/Seduce0068/8f7ecc7cd0c8728250880f29928eb35f>
- インストール/更新URL:
  <https://gist.githubusercontent.com/Seduce0068/8f7ecc7cd0c8728250880f29928eb35f/raw/openFilter.user.js>

`openFilter.js` の `@updateURL` / `@downloadURL` は上記raw URLを指しています。ViolentmonkeyはこのURLを定期的に確認し、`@version` が上がっていれば更新します。

## リリース手順

1. `src/userscripts/open-filter.ts` と `src/userscripts/open-filter.meta.txt` を編集する（生成物の `openFilter.js` は直接編集しない）
2. メタデータの `@version` と本体の `const VERSION` を同じ値に更新する
3. ビルドする
   ```bash
   npm run build
   ```
4. テストを実行する
   ```bash
   npm test
   ```
5. Gistへ公開する
   ```bash
   scripts/publish-openfilter-gist.sh
   ```

`scripts/openfilter-gist-id.txt` にGist IDを保持しています。Gistを削除・作り直した場合は更新してください。

## 注意

- Gistは**公開**です。`openFilter.js` に秘密情報（トークン、共有キー、個人情報）を含めないでください。
- 既存のユーザーは、Gistの内容と `@version` が更新されると自動更新できます。
- インストールは上記URLを開くか、Violentmonkeyの「URLからインストール」に貼り付けます。
