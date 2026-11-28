---
type: Report
title: "nicovideo-mobile-ui.js 改良・安定化・ボタン調査レポート"
description: "swarm-unlimited による調査・設計・実装・レビューの統合結果。"
tags:
  - userscript
  - nicovideo
  - investigation
generated:
  by: DeepSeek Harness
  at: "2026-11-28T14:53:09+09:00"
verified:
  at: "2026-11-28T14:53:09+09:00"
---

## 概要

`nicovideo-mobile-ui.js` を対象に、改良案・動作安定化・使えて
いない機能・ボタンの調査と対処を実施した。エージェントチームは
`swarm-unlimited`（完全無制限プロファイル）で運用し、
`swarm-coding` の `mixed` 種別を R1〜R6 まで実行した。

## 調査結果（R1）

### 実 DOM の確認事実

Playwright で実ページを開き、セレクタの一致を確認した。

- トップページ: ヘッダーは `EventDecorationContainer-header` で、
  `header:has(> a[data-anchor-area='web_header'])` と
  `header[class*='h_webHeader.height']` は 0 件。viewport メタは
  0 件で、補完が必要。
- 視聴ページ: 上記 2 つのヘッダーセレクタは各 1 件、
  `section[class*='grid-template-areas_']` は 1 件。
  `[style*='min-width']` はコメント入力欄の 1 件のみ。
- 検索ページ: `common-header-1ykkee8` は 1 件、
  `common-header-*` は 27 件。
- ユーザーページ: `UserPage-main` は `~=`/`*=` ともに 1 件、
  ヘッダーセレクタは 0 件、viewport メタは 0 件。
- モバイル UA では `www` が `sp.nicovideo.jp/?redirected=1` へ
  302 される。`@match` は `www`/`nicovideo.jp` のみ。
- CSP は `frame-ancestors 'none'` のみで、`@grant none` の
  style 注入はブロックされない。
- `:has()` と `zoom` は Chromium 159 で利用可能。

### 使えていない機能・ボタンの候補

- 操作バーの 2 段目ボタン群に折り返しがなく、
  `overflow-x:hidden` と相まって画面外のボタンがタップ不能に
  なる恐れ（視聴）。
- `MainMenuContainer-menuList` の `overflow-y:hidden` で
  タブのポップオーバーが切れる（ユーザー）。
- SimpleBar をフロー復帰させた結果、末尾到達判定が動かず
  追加読み込みが止まる恐れ（ユーザー）。
- 旧レイアウトのカードで子の `grid-area` が残り、重なりに
  よって下のカードがクリック不能になる恐れ。
- カテゴリナビ・外部リンク・旧ドロワーの非表示は、代替導線の
  裏取りが不足している（仕様判断として保留）。

## 対処内容（R3〜R5）

### 採用した修正

- zoom 補正: 安定幅 `baseLayoutWidth`、自己発火抑制、解除側
  ヒステリシス、`visualViewport.scale` によるピンチ検出、
  `CSS.supports('zoom')` ゲート、rAF 集約、回転時の再採取。
- 再実行時の重複排除: viewport メタと style にマーカーを付け、
  既存要素を再利用して 1 個に正規化。
- セレクタ: ハッシュ固定を接頭辞へ、`[style*='min-width']` を
  textarea 構造へ絞り、`~=` を `*=` に統一。
- 操作要素: ボタン群とタブ行の折り返しと `row-gap:8px`、
  SimpleBar の内部スクロール復帰、カードの `grid-area:auto`、
  `scroll-padding-top:48px`。
- 検証基盤: `tests/check-nicovideo.mjs` を追加し、`npm test` と
  CI の `paths` に組み込んだ。

### 却下・保留した指摘

- 行クランプ解除への `display:block` 追加は、実 DOM で
  `display:flow-root` のため却下。
- ハッシュ固定セレクタの削除は、検索ページで 1 件一致し
  接頭辞化で十分なため却下。
- `calc(100dvh - 64px)` の `vh` フォールバックは、`dvh` が
  Baseline 2022-12-05 のため却下。
- `text-size-adjust:100%`、`overflow-x:hidden`、カテゴリナビ・
  広告リンク・旧ドロワーの非表示方針は仕様変更に該当するため
  保留し、ユーザー判断に委ねる。

## 検証結果（R6）

- `node --check nicovideo-mobile-ui.js`: exit 0
- `node tests/check-nicovideo.mjs`: OK (version 1.3.3)
- `npm run test:check`: 既存 2 件すべて OK
- `git diff --check`: exit 0
- `markdownlint-cli2 tests/README.md`: 0 issues
- `betterleaks git . --log-opts="--all"`: no leaks found
- `npm test`: 既存 `safety.cjs` の同期競合テストが 1 件失敗。
  対象は `openFilter.js` で今回の変更と無関係。2 回連続で同じ
  失敗であり、baseline として区別する。
- コミット: `f3993d9`（push は未実施）

## 未解決点と仕様判断事項

- 実機（Android Firefox / Chrome のデスクトップサイト表示）で
  zoom 補正の発振・ピンチズーム追従を確認する必要がある。
- 旧レイアウトの `Container-list` 子には `grid-area_` が 0 件で、
  追加した保険ルールは現状では一致しない。
- `text-size-adjust` と `overflow-x:hidden` は Modern Web
  Guidance と方針が異なる。仕様維持か変更かを判断する。
- `npm test` の既存失敗は別途対処が必要。
- push は既存失敗が残るため未実施。判断を委ねる。

### Modern Web Guidance

- **`form-factor-adaptation`**: タップ領域 24×24/44×44 と折り返し
  間隔を確保するため、ボタン群とタブ行へ `flex-wrap:wrap` と
  `row-gap:8px` を追加した。"Make every control at least 24×24
  CSS pixels" に従う。
- **`css-layout`**: 長い内容を持つ flex アイテムへ `min-width:0`
  を適用し、固定幅の解除と折り返しで横はみ出しを防いだ。
  "Set `min-inline-size: 0` ... on flex items" に従う。
- **`content-based-styling`**: `:has()` の利用は継続し、
  フォールバックを追加しなかった。"Baseline status for :has():
  Widely available" を確認した。
- **`css`**: JS でクラスを操作せず `:has()` で親をスタイルする
  方針を維持した。
- **`respect-os-text-scale`**: `text-size-adjust:100%` は OS の
  文字拡大と緊張関係があるため、仕様判断として保留した。
