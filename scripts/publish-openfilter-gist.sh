#!/usr/bin/env bash
# openFilter.js を公開Gistへ公開する。
# 使い方: scripts/publish-openfilter-gist.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

gist_id="$(tr -d '[:space:]' < scripts/openfilter-gist-id.txt)"
if [[ -z "$gist_id" ]]; then
    echo "scripts/openfilter-gist-id.txt が空です" >&2
    exit 1
fi
if [[ ! "$gist_id" =~ ^[0-9a-f]{20,64}$ ]]; then
    echo "scripts/openfilter-gist-id.txt の形式が不正です: $gist_id" >&2
    exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
    echo "gh CLI にログインしていません。先に gh auth login を実行してください" >&2
    exit 1
fi

node --check openFilter.js
node tests/check-userscript.mjs

npm run typecheck && npm run build:check

gh gist edit "$gist_id" --filename openFilter.user.js openFilter.js

owner="$(gh api user --jq .login)"
if [[ -z "$owner" ]]; then
    echo "GitHub ユーザー名の取得に失敗しました" >&2
    exit 1
fi
echo "Published: https://gist.githubusercontent.com/${owner}/${gist_id}/raw/openFilter.user.js"
