# Gemini Approver Daemon (Dry-Run / Notify-Only Ready)

`src/userscripts/gemini-safe-auto-approve.ts` と同一の承認カード判定コア（`src/shared/gemini-approval-core.mjs`）を共有する、Kubuntu / Linux 常駐監視デーモンです。

ブラウザタブを閉じていても、専用 Chromium プロファイルで Gemini Task の進行中スレッドを巡回し、承認カードを検知して **Fail-Closed（デフォルトは Notify-Only / ドライラン）** で動作します。

## 0. 前提環境

- Node.js 22 以上（CI は 22.x、Kubuntu 実機では 26.x でも動作確認済み）
- Playwright 用 Chromium（`npx playwright install chromium`）
- 仮想ディスプレイ実行用の `xvfb-run`（例：`sudo apt install xvfb`）
- **Ubuntu 24.04 / 26.04 の AppArmor 制限**: Playwright 同梱 Chromium のユーザー名前空間サンドボックス起動が AppArmor で拒否される場合は、`GEMINI_APPROVER_CHROMIUM_SANDBOX=false` へ落とさず `/etc/apparmor.d/playwright-chromium` プロファイルを追加して `sandbox=true` を維持してください（Playwright 更新で Chromium パスが変わった際はプロファイル内のパスも更新します）。

## 1. 初回ログイン・再ログイン（GUI 上で手動 1 回のみ）

```bash
DISPLAY=:0 node src/daemon/gemini-approver-daemon.mjs --login-only
```

- デスクトップ環境によっては `DISPLAY=:1` を指定してください。
- **Google が Playwright 同梱の Chrome for Testing からのログインを拒否する場合（実機確認済み）**：サービス停止状態でシステムの実 Chrome を使い、同じプロファイルディレクトリへログインしてからデーモンを起動します。

```bash
/usr/bin/google-chrome \
  --user-data-dir="$HOME/.local/state/gemini-approver-daemon/chromium-profile" \
  --password-store=basic --use-mock-keychain --no-first-run --disable-sync \
  https://gemini.google.com/app
```

ログイン完了（「新しいチャット」画面の表示）を確認後にウィンドウを閉じます。プロファイルは `~/.local/state/gemini-approver-daemon/chromium-profile`（`0700`）に保存されます。

## 2. ドライラン（Notify-Only）起動テスト

デフォルトでは一切クリックせず、通知と JSONL 監査ログ（`~/.local/state/gemini-approver-daemon/audit.jsonl`、`0600`）のみ出力します。

```bash
GEMINI_APPROVER_NOTIFY_CMD='notify-send "$GEMINI_NOTIFY_TITLE" "$GEMINI_NOTIFY_BODY"' \
  xvfb-run -a node src/daemon/gemini-approver-daemon.mjs --dry-run --once
```

通知コマンドへは DOM テキストをシェル文字列補間せず、環境変数（`GEMINI_NOTIFY_EVENT`, `GEMINI_NOTIFY_TITLE`, `GEMINI_NOTIFY_BODY`, `GEMINI_NOTIFY_URL`, `GEMINI_NOTIFY_FINGERPRINT`）と標準入力 JSON で渡します（stdin を読まずに終了するコマンドでも EPIPE で落ちません）。URL は userinfo・クエリ・フラグメントを除去した `protocol://host/pathname` に正規化されます。

## 3. キルスイッチと自動承認の解禁条件

- **キルスイッチ**：`touch ~/.local/state/gemini-approver-daemon/PAUSE` を置くと、実行中でもカード単位およびクリック直前（`settleMs` 待機後）に再確認され、即座に `notify-only` へ落ちます。`PAUSE` の権限エラー等（`ENOENT` 以外）も Fail-Closed で停止側（paused）として扱います。
- **自動承認の有効化（ドライラン確認後）**：以下の 2 つを**両方**明示指定した場合のみ `auto-allow` が動きます（空の許可リスト・不正な `GEMINI_APPROVER_ALLOW_KINDS` はいずれも Fail-Closed で `notify-only` になります）。
  - `GEMINI_APPROVER_MODE=auto-allow`
  - `GEMINI_APPROVER_ALLOW_PATTERNS`（改行区切りまたは JSON 配列の正規表現。`systemd` の `EnvironmentFile` では 1 行 JSON 配列をシングルクォートで囲んで指定します。`^pc-cli status$` や `^(?:pc-cli status|git status)$` のように `^...$` でアンカーすることが**必須**で、未アンカー・トップレベル `|`・`^.*$` 等の catch-all は起動時に拒否されます）
- 危険コマンド（複数行コマンド・シェルメタ文字・ラッパー・引用符・順序不問の `rm -rf` / `env -u HOME rm -rf` / `rm "-rf"`、`chmod 666/777`、`sh -c`、`$(...)`、バッククォート、`sudo`、`curl|sh`、`wget|sh`、`git push --force`、`git reset --hard`、`git branch` の作成・削除・改名・コピー、`git diff`/`log`/`show` の `--output`・`--ext-diff`・`--textconv`、送信・削除・公開・購入等）は許可リストより優先して `notify-only` に倒します。
- **認証切れ時の動作**：Google ログイン画面へのリダイレクト等を検知すると、通知成功時のみ永続マーカー（`auth-lost.marker`）を記録して終了コード `2` で停止します。通知コマンドが失敗した場合は終了コード `1` を返し、`systemd` の再起動で再試行します。

## 4. `systemd --user` ユニット雛形

環境変数は `chmod 600` の `EnvironmentFile` に分離し、認証切れ終了コード `2` での再起動ループを防ぐため `RestartPreventExitStatus=2` を指定します。

```ini
[Unit]
Description=Gemini Task Approver Monitor Daemon
After=default.target

[Service]
Type=simple
WorkingDirectory=/path/to/userscript
EnvironmentFile=%h/.config/gemini-approver-daemon/env
ExecStart=/usr/bin/xvfb-run -a /usr/bin/node src/daemon/gemini-approver-daemon.mjs
Restart=on-failure
RestartPreventExitStatus=2
RestartSec=30
TimeoutStopSec=15
MemoryMax=1.5G

[Install]
WantedBy=default.target
```
