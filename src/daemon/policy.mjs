import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_DENY_PATTERNS = [
  /\bsudo\b/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\s+(?:if|of)=/i,
  /\b(?:curl|wget)\b[^|\n]*\|\s*(?:\/[a-z0-9/_-]*\/)?(?:ba|da|z)?sh\b/i,
  /\b(?:curl|wget)\b[\s\S]*?(?:&&|;|\n)\s*(?:\/[a-z0-9/_-]*\/)?(?:ba|da|z)?sh\b/i,
  /\b(?:ba|da|z)?sh\s+-c\b/i,
  /\beval\b/i,
  /\$\([^)]*\)/,
  /`[^`]+`/,
  /--force(?:-with-lease)?\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bdrop\s+table\b/i,
  /\b(delete|remove|trash|purge|destroy)\b/i,
  /\b(send\s+(?:an?\s+)?email|publish|purchase|checkout|payment|transfer)\b/i,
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

const WRAPPER_COMMANDS = new Set([
  'command',
  'env',
  'exec',
  'nice',
  'nohup',
  'stdbuf',
  'time',
  'timeout',
  'xargs',
  'busybox',
]);

const stripQuotes = (token) => {
  let t = String(token || '').trim();
  while (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    t = t.slice(1, -1);
  }
  return t;
};

const checkTokenSliceForDestructive = (rawTokens) => {
  const tokens = rawTokens.map(stripQuotes).filter(Boolean);
  if (tokens.length === 0) return { matched: false, pattern: null };

  // Scan from every plausible command position (handles env -i, timeout 10, xargs, etc.)
  for (let start = 0; start < tokens.length; start += 1) {
    let idx = start;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
      idx += 1;
    }
    if (idx >= tokens.length) break;

    const cmd = tokens[idx].replace(/^.*\//, '').toLowerCase();
    const args = tokens.slice(idx + 1);

    if (cmd === 'rm') {
      let hasRecursive = false;
      let hasForce = false;
      for (const arg of args) {
        if (arg === '--') break;
        if (arg === '--recursive') {
          hasRecursive = true;
        } else if (arg === '--force') {
          hasForce = true;
        } else if (/^-[A-Za-z]+$/.test(arg)) {
          const flags = arg.slice(1);
          if (flags.includes('r') || flags.includes('R')) hasRecursive = true;
          if (flags.includes('f')) hasForce = true;
        }
      }
      if (hasRecursive && hasForce) {
        return { matched: true, pattern: 'rm-recursive-force' };
      }
    }

    if (cmd === 'chmod') {
      const hasWorldWritable = args.some(
        (arg) =>
          // Octal modes where "other" has write bit (2, 3, 6, 7), e.g., 666, 777, 0666, 2777
          /^[0-7]{3,4}$/.test(arg) && /[2367]$/.test(arg)
            ? true
            : /^[augo]*\+[rwx]*w/.test(arg) || /(?:^|,)o=[rwx]*w/.test(arg)
      );
      if (hasWorldWritable) {
        return { matched: true, pattern: 'chmod-world-writable' };
      }
    }

    // Only continue scanning deeper tokens if the current token is a known wrapper/flag/assignment
    if (
      !WRAPPER_COMMANDS.has(cmd) &&
      !tokens[idx].startsWith('-') &&
      !/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]) &&
      !/^\d+$/.test(tokens[idx])
    ) {
      break;
    }
  }

  return { matched: false, pattern: null };
};

/**
 * 順序・結合・引用符・ラッパー（env -i / xargs / timeout / busybox 等）に依存しない破壊的コマンド検出。
 */
export const detectDestructiveShellCommand = (text) => {
  const normalized = String(text || '').replace(/\\\r?\n/g, ' ');
  const segments = normalized
    .split(/[;\n|&]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const segment of segments) {
    const rawTokens = segment.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
    const hit = checkTokenSliceForDestructive(rawTokens);
    if (hit.matched) return hit;
  }

  return { matched: false, pattern: null };
};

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
    for (const entry of parsed) {
      if (typeof entry !== 'string' || !entry.trim()) {
        throw new Error('Pattern list JSON entries must be non-empty strings');
      }
      items.push(entry.trim());
    }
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
  const authLostMarkerFile =
    env.GEMINI_APPROVER_AUTH_MARKER_FILE || join(stateDir, 'auth-lost.marker');

  // Fail-Closed: 未指定時のみ既定 ['task', 'mcp']。明示指定が空または不正値なら [] に倒す。
  let allowKinds;
  if (env.GEMINI_APPROVER_ALLOW_KINDS === undefined) {
    allowKinds = ['task', 'mcp'];
  } else {
    allowKinds = Array.from(
      new Set(
        String(env.GEMINI_APPROVER_ALLOW_KINDS)
          .split(',')
          .map((k) => k.trim().toLowerCase())
          .filter((k) => k === 'task' || k === 'mcp')
      )
    );
  }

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
    authLostMarkerFile,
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
    chromiumSandbox: env.GEMINI_APPROVER_CHROMIUM_SANDBOX !== 'false',
    allowKinds,
    allowPatterns,
    denyPatterns,
    debug: env.GEMINI_APPROVER_DEBUG === '1' || env.GEMINI_APPROVER_DEBUG === 'true',
  };
};

/**
 * 承認カードを Fail-Closed で分類する。
 * デフォルト（notify-only / PAUSE / 空の allowlist）では一切自動承認しない。
 * allowPatterns は codeText が存在する場合は codeText 単体（なければ bodyText）に対して評価するため、
 * ^...$ アンカー指定が意図通りに機能する。
 */
export const classifyApprovalCard = (card, config, options = {}) => {
  const paused = Boolean(options.paused);
  const bodyText = String(card?.bodyText || '').trim();
  const codeText = String(card?.codeText || '').trim();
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

  const destructive = detectDestructiveShellCommand(combined);
  if (destructive.matched) {
    return {
      action: 'notify-only',
      reason: 'matched-deny-pattern',
      matchedPattern: destructive.pattern,
    };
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

  const allowTarget = codeText || bodyText;
  for (const pattern of allowPatterns) {
    if (pattern.test(allowTarget)) {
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
  let parsed = null;
  try {
    parsed = new URL(String(url || ''));
  } catch {
    parsed = null;
  }

  if (parsed) {
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (
      host === 'accounts.google.com' ||
      host.endsWith('.accounts.google.com') ||
      path.includes('/servicelogin') ||
      path.includes('/v3/signin')
    ) {
      return { authLost: true, reason: 'redirected-to-google-signin' };
    }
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
