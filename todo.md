---
type: Todo
title: "userscript プロジェクトTODO"
description: "userscript 固有のタスク。横断タスクはグローバルTODOへ。"
tags:
  - todo
  - tasks
  - "userscript"
generated:
  by: opencode
  at: "2026-11-17T20:11:47+09:00"
status: current
---

## 進行中

（なし）

## 未着手

### 優先度: 高

- [ ] 実機（Android Edge / Chrome のデスクトップサイト表示）
      で zoom 補正の発振・ピンチ追従を検証
- [ ] **`twitterTool.js` の開始処理を `load` 待ちから即時実行へ** —
      根拠 `twitterTool.js:21`, `twitterTool.js:265` / R2-ER / high
      （`document-idle` では `load` は発火済みでミュート全体が無効）
- [ ] **`x-video-swipe-blocker.user.js` の `@match` に apex を追加** —
      根拠 `x-video-swipe-blocker.user.js:7-8` / R1-CF, R3-DEP / high
      （`*.x.com` は `x.com` に一致せず実機で注入されない）
- [ ] **6 本の userscript を検証・CI 対象へ追加** —
      根拠 `package.json:7`, `.github/workflows/userscript-tests.yml:5` /
      R5-VU, R4-TS, R1-ST / high
      （Force PWA / Android DevTools / globalfont / twitterTool /
      youtube-shorts / nicovideo-shorts が無検証）
- [ ] **GAS 保存前に JSON 妥当性を検証** — 根拠 `gas/Code.gs:57-62` /
      R3-GA / high（不正値で以降の全取得が server-error になる）
- [ ] **GAS の catch で例外詳細をログへ残す** —
      根拠 `gas/Code.gs:67-69` / R3-GA, R4-OB / high
- [ ] **Gist 公開スクリプトに完全テストと秘密スキャンをゲート追加** —
      根拠 `scripts/publish-openfilter-gist.sh:15-18` /
      R4-CI, R3-GA, R3-SEC / high
- [ ] **Android DevTools に `@exclude` と opt-in を追加** —
      根拠 `Android DevTools & Hardened Log Export.js:8,22,27-30` /
      R1-CF, R3-SEC, R4-OB / high（機微サイトでも全ログ保存）
- [ ] **openFilter の秘密情報保存失敗で入力を保持** —
      根拠 `openFilter.js:1161-1174` / R2-DI / high
- [ ] **openFilter の 2 世代バックアップを復元可能にする** —
      根拠 `openFilter.js:466-495` / R5-VU, R2-DI / high
      （前世代を書くだけで復元手段が無い）
- [ ] **`x-video-swipe-blocker.user.js` のキーボード遮断を限定** —
      根拠 `x-video-swipe-blocker.user.js:263-273` / R5-UX / high
      （矢印/PageUp/Down を無条件に preventDefault）
- [ ] **`twitterTool.js` の初期ミュート語と解除導線を整備** —
      根拠 `twitterTool.js:31-53` / R5-UX, R3-DEP / high
      （実名・政治・宗教語をサイレント非表示）

### 優先度: 中

- [ ] `text-size-adjust:100%` / `overflow-x:hidden` の方針判断
- [ ] 変更の push 要否を判断（コミット `f3993d9` は未 push）
- [ ] **GAS 送信方式 GET/POST の UI・実装・文書を統一** —
      根拠 `openFilter.js:552-555,1159,2195-2201` /
      R1-AR, R1-ST, R2-DI, R2-FG, R3-DEP / medium
- [ ] **openFilter の同期失敗履歴と通知を追加** —
      根拠 `openFilter.js:633-641` / R4-OB / medium
- [ ] **Android DevTools の `@name`/`@namespace` を明示名へ** —
      根拠 `Android DevTools & Hardened Log Export.js:2-3` /
      R1-CF, R5-UX, R1-ST / medium（現状 `@name C`）
- [ ] **Force PWA の manifest observer 再登録と並行処理を冪等化** —
      根拠 `Force PWA Everywhere.js:861-868` / R2-ER, R1-ST / medium
- [ ] **トーストへ `role=status` / `aria-live` を付与** —
      根拠 `x-video-swipe-blocker.user.js:72-88` / R5-UX / medium
- [ ] **Shorts ブロッカー 2 本で修飾キーを尊重** —
      根拠 `youtube-shorts-blocker.user.js:75-91` / R5-UX / medium
- [ ] **トップ README と tests/README の記述を整備** —
      根拠 `README.md:1`, `tests/README.md:22` /
      R5-VU, R5-DC, R2-FG, R4-TS / medium
- [ ] **CI のアクション SHA ピン・npm audit 有効化・Node 固定** —
      根拠 `.github/workflows/userscript-tests.yml:39-45` /
      R4-CI, R3-DEP / medium
- [ ] **openFilter の層間依存とバックアップ検証を改善** —
      根拠 `openFilter.js:439-445`, `openFilter.js:340-352` /
      R1-AR, R2-DI / medium（大規模リファクタ）
- [ ] **カスタム指示 4 ファイルの重複と OKF 欠落を解消** —
      根拠 `AGENTS.md:17-43`, `週間作り置きレシピ.md:1` /
      R5-DC / medium

### 優先度: 低

- [ ] 旧レイアウト `Container-list` の子構造を再確認
      （現状 `grid-area_` 0 件で保険ルールはデッド）
- [ ] **`x-video-swipe-blocker.user.js` のスワイプ閾値を 24px 以上へ** —
      根拠 `x-video-swipe-blocker.user.js:177-196` / R5-UX / low
- [ ] **globalfontchangeer の closed Shadow DOM 説明を訂正** —
      根拠 `globalfontchangeer-2.js:104-110` / R1-ST / low
- [ ] **nicovideo-shorts の origin 検証と search/hash 保持** —
      根拠 `nicovideo-shorts-blocker.user.js:27-29,69-81` /
      R3-SEC, R1-ST / low
- [ ] **ベンチマークと i18n の基盤を整備** —
      根拠 `tests/safety.cjs:733-740`, `openFilter.js:2099` /
      R5-VU / low
- [ ] **ヘッダー右クラスタが幅0に潰れてアカウント/通知が押せない** —
      検索欄を広げた結果、右クラスタが `x=画面幅 / 幅0` になり
      ログイン時もアイコンが押せない。検索欄の `max-width` を
      右クラスタ幅ぶん譲る調整が必要。
      根拠: Firefox 実測（`innerWidth=1225`、右クラスタ `x=1225 w=0`）/
      lay-shift / medium

## 完了

- [x] `todo.md` をプロジェクト内へ配置（2026-11-17）
- [x] `nicovideo-mobile-ui.js` の調査・設計・実装・レビュー
      （2026-11-28、コミット `f3993d9`）
      - 検証: `node --check` / `check-nicovideo` / `test:check` /
        `git diff --check` / `markdownlint` / `betterleaks` 成功
      - 詳細: `nicovideo-mobile-ui-調査レポート.md`
- [x] 全プロジェクト横断レビューと残タスク発掘（2026-11-28）
      - 15 観点（review 単独 7 / discovery 単独 3 / 両方 5）を
        並列実行し、親が重複・妥当性・重大度を吸収して反映
- [x] 検索候補/履歴パネルの過大サイズとダブルタップ縮小の修正
      （2026-11-30、`1.3.14` `6935538`）
      - パネル高を `50dvh / zoom` に制限し外側タップで閉じられるように
      - 操作バーへ `touch-action: manipulation`、複数指なしの
        scale 変化では補正を解除しない
      - `overflow-x: clip` を `visible` に戻しポップオーバーの
        クリップを解消
- [x] 現行ヘッダーの装飾層 `z_backward` 非表示（2026-11-30、
      `1.3.15` `688347b`）
- [x] 旧レイアウトのヘッダー縦積みとダブルタップ縮小の修正
      （2026-11-30、`1.3.16` `a16b13d`）
      - `.nico-CommonHeaderRoot` 配下の `min-width:100%` が旧
        `#CommonHeader` にも当たり、ナビが1行1項目で縦積みになり
        右クラスタが切れていた。内容幅+縮小禁止へ変更
      - `#CommonHeader` の高さを自動化、`BaseUniLayout-main` と
        `TopPage-section` を端末幅へ、広告 iframe のはみ出しを抑止
      - `html, body` に `touch-action: manipulation`、
        ピンチ判定 300ms、タップ起点で補正を即時復帰
      - 検証: `/` と `/video_top` でヘッダー44px・1段ナビ・
        `documentElement.scrollWidth == innerWidth` を実測
- [x] テスト基盤の固定 sleep・0 件 gate を改善（2026-12-04）
      - `safety.cjs` の FAILED を exit code に反映し、INFO を判定から除外
      - 固定 `waitForTimeout` を条件待ち（`waitForFunction` /
        期限付きポーリング）へ置換
      - GAS の POST 一本化に追随し、同期競合テストの取得を本文の
        `action=fetch` で識別するよう修正
      - `npm test` に gemini/Google の静的チェックを追加
      - 検証: `npm test`（run 39/39、safety 61/61、x-swipe 12 cases）/
        `git diff --check` / betterleaks

## ドッグフーディング結果（2026-11-30、1.3.17）

- [x] モーダルが画面外に出て「反応がない/遠い」に見える問題
      - 全画面ラッパーが `w_[100vw] h_[100vh]` のため zoom 補正下で
        実測 4169x5105 に拡大し、中央のダイアログが画面外へ。
        実画面サイズへ割り戻して解消
- [x] 「…」メニューが画面外（実測 y=-4050）に出る問題
      - サイトが body 直下ラッパーの transform で位置決めしており、
        zoom で座標系が二重スケールされていた。transform を切り
        画面下部シートへ変更
- [x] トップのフッターが幅1pxに潰れて文字が縦積みになる問題
      - `FooterAreaContainer-left` が flex で 1px まで収縮。
        折り返し可能な幅を与えて 212px へ
- [x] 主要ページの横はみ出し・潰れの再点検
      - `/` `/video_top` `/search` `/ranking` `/tag` `/user` で
        `scrollWidth == innerWidth` を確認

### 残る軽微な所見

- `CrossSearch-rowService`（動画/静画/生放送タブ）が 39px 幅。
  アイコン+ラベルの縦組み設計のため実害は小さいが、余裕は少ない。
- 3点メニューの `max-height` が zoom で割られておらず、
  項目数が多いと画面下端に近づく（現状は収まっている）。

## メモ

- グローバルTODO: `~/.config/opencode/todo.md`（複数プロジェクト横断のタスク用）。
- 却下・保留: `text-size-adjust` と `overflow-x:hidden` は仕様変更のため
  既存方針を維持。nicovideo の `:has()` フォールバックと `dvh` の
  `vh` フォールバックは Baseline 対応済みで不要と判定。
- speculative として残す候補: GAS のマルチバイト chunk 上限、
  GitHub Actions のタグ差し替え、公開 URL の可変 master、
  openFilter の CSS 宣言による UI redressing、
  レシピの低温調理器前提、会計標準の実装不在、pageerror 未検証。
- 権限分離: 子は読み取り専用で、書き込み・shell・子間通信を禁止。
  DSH の preset でツール deny を担保していないため未担保。
