# Gemini Approver Daemon (Dry-Run / Notify-Only Ready)

`src/userscripts/gemini-safe-auto-approve.ts` と同一の承認カード判定コア（`src/shared/gemini-approval-core.mjs`）を共有する、Kubuntu / Linux 常駐監視デーモンです。

ブラウザタブを閉じていても、専用 Chromium プロファイルで Gemini Task の進行中スレッドを巡回し、承認カードを検知して **Fail-Closed（デフォルトは Notify-Only / ドライラン）** で動作します。

## 1. 初回ログイン（GUI 上で手動 1 回のみ）

```bash
DISPLAY=:0 node src/daemon/gemini-approver-daemon.mjs --login-only
```

ブラウザが開くので Google アカウントでログインし、ログイン完了後にウィンドウを閉じます。プロファイルは `~/.local/state/gemini-approver-daemon/chromium-profile`（`0700`）に保存されます。

## 2. ドライラン（Notify-Only）起動テスト

デフォルトでは一切クリックせず、通知と JSONL 監査ログ（`~/.local/state/gemini-approver-daemon/audit.jsonl`）のみ出力します。

```bash
GEMINI_APPROVER_NOTIFY_CMD='notify-send "$GEMINI_NOTIFY_TITLE" "$GEMINI_NOTIFY_BODY"' \
  xvfb-run -a node src/daemon/gemini-approver-daemon.mjs --dry-run
```

通知コマンドへは DOM テキストをシェル文字列補間せず、環境変数（`GEMINI_NOTIFY_EVENT`, `GEMINI_NOTIFY_TITLE`, `GEMINI_NOTIFY_BODY`, `GEMINI_NOTIFY_URL`, `GEMINI_NOTIFY_FINGERPRINT`）と標準入力 JSON で渡します。

## 3. キルスイッチと自動承認の解禁条件

- **キルスイッチ**：`touch ~/.local/state/gemini-approver-daemon/PAUSE` を置くと、実行中でも即座に全カードが `notify-only` へ落ちます。
- **自動承認の有効化（ドライラン確認後）**：以下の 2 つを**両方**明示指定した場合のみ `auto-allow` が動きます（空の許可リストは Fail-Closed で `notify-only` になります）。
  - `GEMINI_APPROVER_MODE=auto-allow`
  - `GEMINI_APPROVER_ALLOW_PATTERNS`（改行区切りまたは JSON 配列の正規表現）
- 危険パターン（`rm -rf`, `sudo`, `送信`, `削除`, `公開`, `購入` 等）は許可リストより優先して `notify-only` に倒します。

## 4. `systemd --user` ユニット雛形

```ini
[Unit]
Description=Gemini Task Approver Monitor Daemon
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/path/to/userscript
Environment=GEMINI_APPROVER_MODE=notify-only
Environment=GEMINI_APPROVER_NOTIFY_CMD=/path/to/your-notify-wrapper.sh
ExecStart=/usr/bin/xvfb-run -a /usr/bin/node src/daemon/gemini-approver-daemon.mjs
Restart=on-failure
RestartSec=30
MemoryMax=1.5G

[Install]
WantedBy=default.target
```
