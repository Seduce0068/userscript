# Gemini Approver Daemon (Dry-Run / Notify-Only Ready)

`src/userscripts/gemini-safe-auto-approve.ts` と同一の承認カード判定コア（`src/shared/gemini-approval-core.mjs`）を共有する、Kubuntu / Linux 常駐監視デーモンです。

ブラウザタブを閉じていても、専用 Chromium プロファイルで Gemini Task の進行中スレッドを巡回し、承認カードを検知して **Fail-Closed（デフォルトは Notify-Only / ドライラン）** で動作します。

## 0. 前提環境と AppArmor（Ubuntu 24.04 / 26.04）

- Node.js 22 以上（CI は 22.x、Kubuntu 実機では 26.x でも動作確認済み）
- Playwright 用 Chromium（`npx playwright install chromium`）
- 仮想ディスプレイ実行用の `xvfb-run`（例：`sudo apt install xvfb`）
- **Ubuntu 24.04 / 26.04 の AppArmor 制限**: Playwright 同梱 Chromium のユーザー名前空間サンドボックス起動が AppArmor で拒否される場合は、`GEMINI_APPROVER_CHROMIUM_SANDBOX=false` へ落とさず `/etc/apparmor.d/playwright-chromium` を配置して `sandbox=true` を維持します（Playwright 更新で Chromium パスが変わった際はパスも更新します）。

```apparmor
abi <abi/4.0>,
include <tunables/global>

profile playwright-chromium /home/*/.cache/ms-playwright/chromium-*/chrome-linux*/chrome flags=(unconfined) {
  userns,
  include if exists <local/playwright-chromium>
}
```

```bash
sudo apparmor_parser -r /etc/apparmor.d/playwright-chromium
sudo aa-status | grep playwright-chromium
```

## 1. 初回ログイン・再ログイン（GUI 上で手動 1 回のみ）

```bash
DISPLAY=:0 node src/daemon/gemini-approver-daemon.mjs --login-only
```

- デスクトップ環境によっては `DISPLAY=:1` を指定してください。
- **Google が Playwright 同梱の Chrome for Testing からのログインを拒否する場合（実機確認済み）**：サービス停止状態でシステムの実 Chrome を使い、同じプロファイルディレクトリ（`GEMINI_APPROVER_PROFILE_DIR` で上書きしている場合はそのパス）へログインしてからデーモンを起動します。
- 既定では OS keyring を使う起動（`--password-store=basic --use-mock-keychain` なし）を推奨します。headless の `xvfb-run` 環境で OS keyring を参照できず引き継ぎに失敗する場合のみ `--password-store=basic --use-mock-keychain` を併用し、プロファイルディレクトリの `0700` 維持・バックアップ除外・必要に応じた専用アカウント利用を徹底してください。

```bash
PROFILE_DIR="${GEMINI_APPROVER_PROFILE_DIR:-$HOME/.local/state/gemini-approver-daemon/chromium-profile}"
/usr/bin/google-chrome \
  --user-data-dir="$PROFILE_DIR" \
  --no-first-run --disable-sync \
  https://gemini.google.com/app
```

ログイン完了（「新しいチャット」画面の表示）を確認後にウィンドウを閉じます。プロファイルは `$PROFILE_DIR`（`0700`）に保存されます。

## 2. ドライラン（Notify-Only）起動テスト

デフォルトでは一切クリックせず、通知と JSONL 監査ログ（`~/.local/state/gemini-approver-daemon/audit.jsonl`、`0600`）のみ出力します。

```bash
GEMINI_APPROVER_NOTIFY_CMD='notify-send "$GEMINI_NOTIFY_TITLE" "$GEMINI_NOTIFY_BODY"' \
  xvfb-run -a node src/daemon/gemini-approver-daemon.mjs --dry-run --once
```

通知コマンドへは DOM テキストをシェル文字列補間せず、環境変数（`GEMINI_NOTIFY_EVENT`, `GEMINI_NOTIFY_TITLE`, `GEMINI_NOTIFY_BODY`, `GEMINI_NOTIFY_URL`, `GEMINI_NOTIFY_FINGERPRINT`）と標準入力 JSON で渡します（stdin を読まずに終了するコマンドでも EPIPE で落ちません）。URL は userinfo・クエリ・フラグメントを除去した `protocol://host/pathname` に正規化されます。

## 3. キルスイッチと自動承認の解禁条件

- **キルスイッチ**：`touch ~/.local/state/gemini-approver-daemon/PAUSE` を置くと、実行中でもカード単位およびクリック直前（`settleMs` 待機後）に再確認され、即座に `notify-only` へ落ちます。`PAUSE` の権限エラー等（`ENOENT` 以外）も Fail-Closed で停止側（paused）として扱います。
- **自動承認の有効化（ドライラン確認後）**：`GEMINI_APPROVER_MODE=auto-allow` に加え、安全な非空の `GEMINI_APPROVER_ALLOW_PATTERNS` **または** `GEMINI_APPROVER_ALLOW_ALL=1|true` のいずれかを明示指定した場合のみ `auto-allow` が動きます（`ALLOW_ALL` 未指定時の空の許可リスト・不正な `GEMINI_APPROVER_ALLOW_KINDS` はいずれも Fail-Closed で `notify-only` になります）。
  - `GEMINI_APPROVER_MODE=auto-allow`
  - `GEMINI_APPROVER_ALLOW_PATTERNS`（改行区切りまたは JSON 配列の正規表現。`systemd` の `EnvironmentFile` では 1 行 JSON 配列をシングルクォートで囲んで指定します。`^pc-cli status$` や `^(?:pc-cli status|git status)$` のように `^...$` でアンカーすることが**必須**で、未アンカー・トップレベル `|`・および `^.*$` / `^(.*)$` / `^(?:$|.*)$` 等のカナリア検査に一致する catch-all パターンは起動時・分類時に拒否されます）
  - `GEMINI_APPROVER_ALLOW_ALL`（既定 `false`。`1` または `true` を明示指定し、`GEMINI_APPROVER_MODE=auto-allow` のときのみ、`allowKinds` に一致する確認カードをコマンド内容にかかわらず自動押下します。`--dry-run`・`PAUSE` キルスイッチ・`allowKinds`・監査ログ記録は引き続き有効です。誤操作やプロンプトインジェクション時の危険コマンドもそのまま承認されるため、リスクを理解したうえで自己責任で有効化してください）
- **既定動作（`GEMINI_APPROVER_ALLOW_ALL` 未指定 / `false` 時）**では、危険コマンド（複数行コマンド・シェルメタ文字・ラッパー・引用符・順序不問の `rm -rf` / `env -u HOME rm -rf` / `rm "-rf"`、`chmod 666/777`、`sh -c`、`$(...)`、バッククォート、`sudo`、`curl|sh`、`wget|sh`、git グローバルオプション（`-C` / `-c` / `--git-dir` / `--no-pager` 等）経由を含む `git push --force`・`git reset --hard`・`git clean -f`・`git branch` の作成/削除/改名/コピー/upstream 変更・`git diff`/`log`/`show` の `--output`/`--ext-diff`/`--textconv`、送信・削除・公開・購入等）は許可リストより優先して `notify-only` に倒します。一方 `GEMINI_APPROVER_ALLOW_ALL=1|true` 有効時は、これらおよび `maxCodeLength` 検査もバイパスされ、`allowKinds` に一致する確認カードが無条件で自動承認されます。
- **認証切れ時の動作**：Google ログイン画面へのリダイレクト等を検知すると、通知成功時のみ永続マーカー（`auth-lost.marker`）を記録して終了コード `2` で停止します。通知コマンドが失敗した場合は終了コード `1` を返し、`systemd` の再起動で再試行します。

## 4. `systemd --user` ユニットと環境ファイル雛形

環境ファイルは `chmod 600` で分離します。

```bash
mkdir -p "$HOME/.config/gemini-approver-daemon"
chmod 700 "$HOME/.config/gemini-approver-daemon"
cat <<'EOF' > "$HOME/.config/gemini-approver-daemon/env"
GEMINI_APPROVER_MODE=notify-only
GEMINI_APPROVER_NOTIFY_CMD='notify-send "$GEMINI_NOTIFY_TITLE" "$GEMINI_NOTIFY_BODY"'
EOF
chmod 600 "$HOME/.config/gemini-approver-daemon/env"
```

ユニットファイル（`~/.config/systemd/user/gemini-approver-daemon.service`）では、認証切れ終了コード `2` での再起動ループを防ぐため `RestartPreventExitStatus=2` を指定します。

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

起動・稼働確認:

```bash
systemctl --user daemon-reload
systemctl --user enable --now gemini-approver-daemon.service
systemctl --user status gemini-approver-daemon.service --no-pager
journalctl --user -u gemini-approver-daemon.service -n 30 --no-pager
```

## 5. 上限・フォールバック通知バナー検知（`quota-monitor`）

自動承認ループとは完全に分離された非ブロッキング処理として、UI 専用領域（バナー・ヘッダ・アラート・ダイアログ・モデル選択・入力欄周辺）のみを走査します。チャット本文コンテナ配下およびチャット本文を内包するコンテナ・長文テキスト（2000 文字超）は除外するため、会話内容による誤検知を防ぎます。

- 状態遷移（`normal` ↔ `limited`）が連続一致回数と最小保持時間（ヒステリシス）を満たした場合のみ通知を発火します。
- 既定では**通知送信は無効（`GEMINI_APPROVER_QUOTA_NOTIFY_ENABLED=false`）**で、状態ファイル（`<stateDir>/quota-state.json`、`0600`）の記録のみ行います。
- 検知処理や通知コマンドでエラーが起きても警告ログを出して継続し、自動承認ループを停止させません。

```bash
# ~/.config/gemini-approver-daemon/env に追記する例
GEMINI_APPROVER_QUOTA_MONITOR_ENABLED=true
# 通知送信を有効化する場合のみ明示指定（pc-done-notify を execFile 固定引数で呼び出し）
GEMINI_APPROVER_QUOTA_NOTIFY_ENABLED=true
GEMINI_APPROVER_QUOTA_NOTIFY_CMD=pc-done-notify
GEMINI_APPROVER_QUOTA_NOTIFY_TIMEOUT_MS=10000
GEMINI_APPROVER_QUOTA_CONSECUTIVE_LIMIT=2
GEMINI_APPROVER_QUOTA_CONSECUTIVE_CLEAR=2
GEMINI_APPROVER_QUOTA_MIN_HOLD_MS=300000
# 任意: 既定パスは <stateDir>/quota-state.json
# GEMINI_APPROVER_QUOTA_STATE_FILE=/path/to/quota-state.json
# 任意: JSON 配列でパターン上書き（文字列または {"label":"...","pattern":"...","flags":"i"}）
# GEMINI_APPROVER_QUOTA_PATTERNS='["利用の上限に達しました",{"label":"en-limit","pattern":"usage limit reached","flags":"i"}]'
```

## 6. 停止・ロールバック・アンインストール

- **即時一時停止（再起動不要）**: `touch "$HOME/.local/state/gemini-approver-daemon/PAUSE"`（再開は `rm -f`）
- **`notify-only` へ戻す**: `~/.config/gemini-approver-daemon/env` の `GEMINI_APPROVER_MODE=notify-only` へ変更し `systemctl --user restart gemini-approver-daemon.service`
- **完全停止・撤去**:

```bash
systemctl --user disable --now gemini-approver-daemon.service
rm -f "$HOME/.config/systemd/user/gemini-approver-daemon.service"
systemctl --user daemon-reload
# 必要に応じて状態ファイル（認証プロファイル・監査ログ）と AppArmor プロファイルも撤去
rm -rf "$HOME/.local/state/gemini-approver-daemon" "$HOME/.config/gemini-approver-daemon"
sudo apparmor_parser -R /etc/apparmor.d/playwright-chromium 2>/dev/null || true
sudo rm -f /etc/apparmor.d/playwright-chromium
```
