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

- [ ] 実機（Android Firefox / Chrome のデスクトップサイト表示）
      で zoom 補正の発振・ピンチ追従を検証
- [ ] 既存 `safety.cjs` の同期競合テスト失敗を調査・修正
      （baseline。本次変更と無関係）

### 優先度: 中

- [ ] `text-size-adjust:100%` / `overflow-x:hidden` の方針判断
- [ ] 変更の push 要否を判断（コミット `f3993d9` は未 push）

### 優先度: 低

- [ ] 旧レイアウト `Container-list` の子構造を再確認
      （現状 `grid-area_` 0 件で保険ルールはデッド）

## 完了

- [x] `todo.md` をプロジェクト内へ配置（2026-11-17）
- [x] `nicovideo-mobile-ui.js` の調査・設計・実装・レビュー
      （2026-11-28、コミット `f3993d9`）
      - 検証: `node --check` / `check-nicovideo` / `test:check` /
        `git diff --check` / `markdownlint` / `betterleaks` 成功
      - 詳細: `nicovideo-mobile-ui-調査レポート.md`

## メモ

- グローバルTODO: `~/.config/opencode/todo.md`（複数プロジェクト横断のタスク用）。
