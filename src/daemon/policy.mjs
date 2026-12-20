import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_DENY_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f\b/i,
  /\bsudo\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bchmod\s+777\b/i,
  /\bcurl\b[^|\n]*\|\s*(ba)?sh\b/i,
  /--force(-with-lease)?\b/i,
  /\bdrop\s+table\b/i,
  /\b(delete|remove|trash|purge|destroy)\b/i,
  /\b(send\s+email|publish|purchase|checkout|payment|transfer)\b/i,
  /(送信|送付|削除|公開|購入|決済|支払い|送金|パスワード|認証情報)/,
];

const DEFAULT_MAX_CODE_LENGTH = 4000;
const MIN_POLL_INTERVAL_MS = 3000;
const MAX_POLL_INTERVAL_MS = 300000;
const DEFAULT_POLL_INTERVAL_MS = 12000;
const DEFAULT_SWEEP_LIMIT = 5;
const MAX_SWEEP_LIMIT = 10;
const DEFAULT_SETTLE_MS = 500;
const DEFAULT_NOTIFY_TTL_MS = 30 * 60 * 1000;

export const parsePatternList = (raw) => {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];

  let items = [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error('Pattern list JSON must be an array of strings');
    }
    items = parsed.map((entry) => String(entry).trim()).filter(Boolean);
  } else {
    items = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
  }

  return items.map((pattern) => new RegExp(pattern, 'i'));
};

const clampInt = (raw, fallback, min, max) => {
  const num = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
};

export const parseDaemonConfig = (env = process.env, argv = process.argv.slice(2)) => {
  const flags = new Set(argv);
  const loginOnly = flags.has('--login-only');
  const dryRunFlag = flags.has('--dry-run');
  const once = flags.has('--once');

  const rawMode = String(env.GEMINI_APPROVER_MODE || 'notify-only').trim().toLowerCase();
  const mode = !dryRunFlag && rawMode === 'auto-allow' ? 'auto-allow' : 'notify-only';

  const stateDir =
    env.GEMINI_APPROVER_STATE_DIR || join(homedir(), '.local', 'state', 'gemini-approver-daemon');
  const profileDir = env.GEMINI_APPROVER_PROFILE_DIR || join(stateDir, 'chromium-profile');
  const pauseFile = env.GEMINI_APPROVER_PAUSE_FILE || join(stateDir, 'PAUSE');
  const auditLogPath = env.GEMINI_APPROVER_AUDIT_LOG || join(stateDir, 'audit.jsonl');

  const rawKinds = String(env.GEMINI_APPROVER_ALLOW_KINDS || 'task,mcp')
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k === 'task' || k === 'mcp');
  const allowKinds = rawKinds.length > 0 ? Array.from(new Set(rawKinds)) : ['task', 'mcp'];

  const allowPatterns = parsePatternList(env.GEMINI_APPROVER_ALLOW_PATTERNS);
  const extraDenyPatterns = parsePatternList(env.GEMINI_APPROVER_DENY_PATTERNS);
  const denyPatterns = [...DEFAULT_DENY_PATTERNS, ...extraDenyPatterns];

  return {
    mode,
    loginOnly,
    once,
    baseUrl: env.GEMINI_APPROVER_BASE_URL || 'https://gemini.google.com/app',
    stateDir,
    profileDir,
    pauseFile,
    auditLogPath,
    notifyCmd: env.GEMINI_APPROVER_NOTIFY_CMD ? String(env.GEMINI_APPROVER_NOTIFY_CMD).trim() : '',
    notifyTimeoutMs: clampInt(env.GEMINI_APPROVER_NOTIFY_TIMEOUT_MS, 10000, 1000, 60000),
    notifyTtlMs: clampInt(env.GEMINI_APPROVER_NOTIFY_TTL_MS, DEFAULT_NOTIFY_TTL_MS, 10000, 86400000),
    pollIntervalMs: clampInt(
      env.GEMINI_APPROVER_POLL_INTERVAL_MS,
      DEFAULT_POLL_INTERVAL_MS,
      MIN_POLL_INTERVAL_MS,
      MAX_POLL_INTERVAL_MS
    ),
    sweepLimit: clampInt(env.GEMINI_APPROVER_SWEEP_LIMIT, DEFAULT_SWEEP_LIMIT, 1, MAX_SWEEP_LIMIT),
    settleMs: clampInt(env.GEMINI_APPROVER_SETTLE_MS, DEFAULT_SETTLE_MS, 100, 5000),
    maxCodeLength: clampInt(
      env.GEMINI_APPROVER_MAX_CODE_LENGTH,
      DEFAULT_MAX_CODE_LENGTH,
      100,
      50000
    ),
    allowKinds,
    allowPatterns,
    denyPatterns,
    debug: env.GEMINI_APPROVER_DEBUG === '1' || env.GEMINI_APPROVER_DEBUG === 'true',
  };
};

/**
 * 承認カードを Fail-Closed で分類する。
 * デフォルト（notify-only / PAUSE / 空の allowlist）では一切自動承認しない。
 */
export const classifyApprovalCard = (card, config, options = {}) => {
  const paused = Boolean(options.paused);
  const bodyText = String(card?.bodyText || '');
  const codeText = String(card?.codeText || '');
  const combined = codeText ? `${bodyText}\n${codeText}` : bodyText;

  if (config.mode !== 'auto-allow') {
    return { action: 'notify-only', reason: 'dry-run-mode' };
  }

  if (paused) {
    return { action: 'notify-only', reason: 'paused-kill-switch' };
  }

  if (!Array.isArray(config.allowKinds) || !config.allowKinds.includes(card?.kind)) {
    return { action: 'notify-only', reason: 'kind-not-allowed' };
  }

  if (codeText.length > (config.maxCodeLength ?? DEFAULT_MAX_CODE_LENGTH)) {
    return { action: 'notify-only', reason: 'code-too-large' };
  }

  const denyPatterns = config.denyPatterns || DEFAULT_DENY_PATTERNS;
  for (const pattern of denyPatterns) {
    if (pattern.test(combined)) {
      return {
        action: 'notify-only',
        reason: 'matched-deny-pattern',
        matchedPattern: pattern.source,
      };
    }
  }

  const allowPatterns = config.allowPatterns || [];
  if (allowPatterns.length === 0) {
    return { action: 'notify-only', reason: 'empty-allowlist-fail-closed' };
  }

  for (const pattern of allowPatterns) {
    if (pattern.test(combined)) {
      return {
        action: 'auto-allow',
        reason: 'matched-allow-pattern',
        matchedPattern: pattern.source,
      };
    }
  }

  return { action: 'notify-only', reason: 'no-allowlist-match' };
};

export const detectAuthLost = (url, pageText = '') => {
  const normalizedUrl = String(url || '').toLowerCase();
  if (
    normalizedUrl.includes('accounts.google.com') ||
    normalizedUrl.includes('/servicelogin') ||
    normalizedUrl.includes('/v3/signin')
  ) {
    return { authLost: true, reason: 'redirected-to-google-signin' };
  }

  const text = String(pageText || '');
  const looksLoggedOut =
    (/sign in/i.test(text) && /gemini/i.test(text) && !/new chat|新しいチャット/i.test(text)) ||
    (/ログイン/.test(text) && /アカウントを選択/.test(text));
  if (looksLoggedOut) {
    return { authLost: true, reason: 'signin-prompt-detected' };
  }

  return { authLost: false, reason: 'ok' };
};
