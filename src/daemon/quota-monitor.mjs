import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { redactSecrets } from './audit.mjs';

export const QUOTA_UI_SELECTORS = [
  '[role="alert"]',
  '[role="status"]',
  '[role="banner"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  'header',
  '.banner',
  '.toast',
  '.snackbar',
  'mat-snack-bar-container',
  '[data-testid*="banner" i]',
  '[data-testid*="quota" i]',
  '[data-testid*="limit" i]',
  '[data-testid*="model" i]',
  'model-picker',
  '.model-selector',
  '[aria-haspopup="menu"]',
  'input-area-v2',
  'input-container',
  'rich-textarea',
  '.input-area-container',
  '.input-area',
  'form',
  '[data-testid*="composer" i]',
];

export const QUOTA_EXCLUDED_CONTAINER_SELECTORS = [
  'message-content',
  'user-query',
  'model-response',
  '.conversation-container',
  '.chat-history',
  '.response-content',
  '.markdown',
  'main article',
  '[data-test-id*="message" i]',
  '[data-testid*="message" i]',
  '[data-testid*="conversation" i]',
  '[data-message-author-role]',
];

export const MAX_BANNER_TEXT_LENGTH = 2000;
export const DEFAULT_QUOTA_CONSECUTIVE_LIMIT = 2;
export const DEFAULT_QUOTA_CONSECUTIVE_CLEAR = 2;
export const DEFAULT_QUOTA_MIN_HOLD_MS = 5 * 60 * 1000;
export const DEFAULT_QUOTA_NOTIFY_CMD = 'pc-done-notify';
export const DEFAULT_QUOTA_NOTIFY_TIMEOUT_MS = 10 * 1000;

export const DEFAULT_QUOTA_PATTERNS = [
  {
    label: 'jp-rate-limit-reached',
    regex: /(?:利用|使用|リクエスト|メッセージ|回数|クオータ|クォータ)(?:の上限|制限)に(?:達しました|到達しました)/,
  },
  {
    label: 'jp-limit-reached-bare',
    regex:
      /上限に達しました(?:\s*[・•]|[\s。、,.（(]{1,4}[0-9０-９]{1,2}[:：][0-9０-９]{2}に|\s*[^。\n]{0,24}(?:リセット|回復|まで))/,
  },
  {
    label: 'jp-limit-reached-usage-link',
    regex: /上限に達しました.{0,120}使用状況を表示|使用状況を表示.{0,120}上限に達しました/,
  },
  {
    label: 'jp-fallback-model',
    regex: /(?:制限|上限)に達したため.{0,30}(?:切り替え|フォールバック|別のモデル|軽量モデル)/,
  },
  {
    label: 'jp-try-again-later',
    regex: /(?:しばらくしてから|後ほど|リセット後に).{0,20}(?:もう一度お試し|再度お試し)/,
  },
  {
    label: 'en-limit-reached',
    regex:
      /\b(?:you(?:'ve| have)\s+reached\s+(?:your|the)\s+(?:usage|rate|message|prompt|daily|hourly|weekly)?\s*limit|usage\s+limit\s+reached|quota\s+exceeded)\b/i,
  },
  {
    label: 'en-fallback-model',
    regex: /\bswitch(?:ed|ing)\s+to\s+(?:a\s+)?(?:fallback|lighter|different|basic)\s+model\b/i,
  },
  {
    label: 'en-limit-reset',
    regex: /\b(?:limit\s+will\s+reset|try\s+again\s+(?:after|in)\s+\d+)\b/i,
  },
];

const parseBooleanEnv = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
};

const parseNonNegativeInt = (value, fallback, min = 0) => {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number.parseInt(String(value).trim(), 10);
  if (!Number.isFinite(num) || num < min) return fallback;
  return num;
};

/**
 * GEMINI_APPROVER_QUOTA_PATTERNS (JSON 配列) を検証付きでコンパイルする。
 * 文字列要素または { label, pattern, flags } オブジェクトを受け付ける。
 * 不正時は警告を出して既定パターンにフォールバックする。
 */
export const parseQuotaPatterns = (rawPatterns, { warn = console.warn } = {}) => {
  if (rawPatterns === undefined || rawPatterns === null || String(rawPatterns).trim() === '') {
    return DEFAULT_QUOTA_PATTERNS.map((p) => ({ ...p }));
  }

  let parsed;
  try {
    parsed = typeof rawPatterns === 'string' ? JSON.parse(rawPatterns) : rawPatterns;
  } catch (err) {
    warn(
      `[quota-monitor] Invalid GEMINI_APPROVER_QUOTA_PATTERNS JSON; using defaults: ${redactSecrets(err?.message || String(err), 160)}`
    );
    return DEFAULT_QUOTA_PATTERNS.map((p) => ({ ...p }));
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    warn('[quota-monitor] GEMINI_APPROVER_QUOTA_PATTERNS must be a non-empty JSON array; using defaults.');
    return DEFAULT_QUOTA_PATTERNS.map((p) => ({ ...p }));
  }

  const compiled = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const entry = parsed[i];
    try {
      if (typeof entry === 'string' && entry.trim()) {
        compiled.push({
          label: `custom-${i + 1}`,
          regex: new RegExp(entry, 'i'),
        });
      } else if (entry && typeof entry === 'object' && typeof entry.pattern === 'string' && entry.pattern.trim()) {
        const flags = typeof entry.flags === 'string' ? entry.flags.replace(/[^imu]/g, '') : 'i';
        const label =
          typeof entry.label === 'string' && entry.label.trim()
            ? redactSecrets(entry.label.trim(), 80)
            : `custom-${i + 1}`;
        compiled.push({
          label,
          regex: new RegExp(entry.pattern, flags),
        });
      } else {
        throw new Error(`unsupported pattern entry at index ${i}`);
      }
    } catch (err) {
      warn(
        `[quota-monitor] Skipping invalid quota pattern at index ${i}: ${redactSecrets(err?.message || String(err), 160)}`
      );
    }
  }

  if (compiled.length === 0) {
    warn('[quota-monitor] No valid entries in GEMINI_APPROVER_QUOTA_PATTERNS; using defaults.');
    return DEFAULT_QUOTA_PATTERNS.map((p) => ({ ...p }));
  }

  return compiled;
};

export const parseQuotaMonitorConfig = (env = process.env, stateDir = '') => {
  const defaultStateFile = stateDir ? join(stateDir, 'quota-state.json') : 'quota-state.json';
  const rawNotifyCmd = String(env.GEMINI_APPROVER_QUOTA_NOTIFY_CMD ?? '').trim();
  return {
    enabled: parseBooleanEnv(env.GEMINI_APPROVER_QUOTA_MONITOR_ENABLED, true),
    notifyEnabled: parseBooleanEnv(env.GEMINI_APPROVER_QUOTA_NOTIFY_ENABLED, false),
    notifyCmd: rawNotifyCmd || DEFAULT_QUOTA_NOTIFY_CMD,
    notifyTimeoutMs: parseNonNegativeInt(
      env.GEMINI_APPROVER_QUOTA_NOTIFY_TIMEOUT_MS,
      DEFAULT_QUOTA_NOTIFY_TIMEOUT_MS,
      1000
    ),
    consecutiveLimit: parseNonNegativeInt(
      env.GEMINI_APPROVER_QUOTA_CONSECUTIVE_LIMIT,
      DEFAULT_QUOTA_CONSECUTIVE_LIMIT,
      1
    ),
    consecutiveClear: parseNonNegativeInt(
      env.GEMINI_APPROVER_QUOTA_CONSECUTIVE_CLEAR,
      DEFAULT_QUOTA_CONSECUTIVE_CLEAR,
      1
    ),
    minHoldMs: parseNonNegativeInt(env.GEMINI_APPROVER_QUOTA_MIN_HOLD_MS, DEFAULT_QUOTA_MIN_HOLD_MS, 0),
    stateFile: String(env.GEMINI_APPROVER_QUOTA_STATE_FILE || '').trim() || defaultStateFile,
    patterns: parseQuotaPatterns(env.GEMINI_APPROVER_QUOTA_PATTERNS),
  };
};

export const matchQuotaBannerText = (candidates, patterns = DEFAULT_QUOTA_PATTERNS) => {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { matched: false, matchedLabel: '', snippet: '' };
  }
  for (const raw of candidates) {
    const normalized = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!normalized || normalized.length > MAX_BANNER_TEXT_LENGTH) continue;
    for (const pat of patterns) {
      if (pat.regex.test(normalized)) {
        return {
          matched: true,
          matchedLabel: pat.label,
          snippet: redactSecrets(normalized, 160),
        };
      }
    }
  }
  return { matched: false, matchedLabel: '', snippet: '' };
};

export const collectQuotaBannerCandidates = async (
  page,
  {
    uiSelectors = QUOTA_UI_SELECTORS,
    excludedSelectors = QUOTA_EXCLUDED_CONTAINER_SELECTORS,
    maxTextLength = MAX_BANNER_TEXT_LENGTH,
  } = {}
) => {
  if (!page || typeof page.evaluate !== 'function') return [];
  try {
    return await page.evaluate(
      ({ uiSels, exclSels, maxLen }) => {
        const excludedQuery = exclSels.join(', ');
        const seen = new Set();
        const texts = [];
        for (const selector of uiSels) {
          let nodes;
          try {
            nodes = document.querySelectorAll(selector);
          } catch {
            continue;
          }
          for (const el of nodes) {
            if (!el || typeof el.closest !== 'function') continue;
            // チャット本文配下の要素は絶対に走査しない
            if (el.closest(excludedQuery)) continue;
            // チャット本文全体を内包する巨大コンテナも除外する
            if (typeof el.querySelector === 'function' && el.querySelector(excludedQuery)) continue;
            const rawText = String(el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (!rawText || rawText.length > maxLen) continue;
            if (seen.has(rawText)) continue;
            seen.add(rawText);
            texts.push(rawText);
          }
        }
        return texts;
      },
      {
        uiSels: uiSelectors,
        exclSels: excludedSelectors,
        maxLen: maxTextLength,
      }
    );
  } catch {
    return [];
  }
};

const defaultState = () => ({
  state: 'normal',
  matchedLabel: '',
  consecutiveMatches: 0,
  consecutiveClears: 0,
  updatedAt: null,
  lastTransitionAt: null,
  lastNotifiedAt: null,
  lastNotifyStatus: null,
});

export const loadQuotaState = async (stateFile) => {
  try {
    const raw = await readFile(stateFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultState();
    return {
      state: parsed.state === 'limited' ? 'limited' : 'normal',
      matchedLabel: typeof parsed.matchedLabel === 'string' ? parsed.matchedLabel : '',
      consecutiveMatches: Number.isInteger(parsed.consecutiveMatches) && parsed.consecutiveMatches >= 0
        ? parsed.consecutiveMatches
        : 0,
      consecutiveClears: Number.isInteger(parsed.consecutiveClears) && parsed.consecutiveClears >= 0
        ? parsed.consecutiveClears
        : 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      lastTransitionAt: typeof parsed.lastTransitionAt === 'string' ? parsed.lastTransitionAt : null,
      lastNotifiedAt: typeof parsed.lastNotifiedAt === 'string' ? parsed.lastNotifiedAt : null,
      lastNotifyStatus: typeof parsed.lastNotifyStatus === 'string' ? parsed.lastNotifyStatus : null,
    };
  } catch {
    return defaultState();
  }
};

export const saveQuotaState = async (stateFile, state) => {
  const dir = dirname(stateFile);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await chmod(dir, 0o700);
  } catch {
    // Ignore chmod failures on filesystems without POSIX modes.
  }

  const tmpPath = `${stateFile}.tmp.${process.pid}`;
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_TRUNC |
    (fsConstants.O_NOFOLLOW || 0);
  const handle = await open(tmpPath, flags, 0o600);
  try {
    try {
      await handle.chmod(0o600);
    } catch {
      // Ignore fchmod failures on filesystems without POSIX modes.
    }
    await handle.write(`${JSON.stringify(state, null, 2)}\n`, null, 'utf8');
  } catch (err) {
    await handle.close().catch(() => {});
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
  await handle.close();
  await rename(tmpPath, stateFile);
  try {
    await chmod(stateFile, 0o600);
  } catch {
    // Ignore chmod failures on filesystems without POSIX modes.
  }
};

/**
 * 状態遷移判定（純粋関数）。
 * 連続一致回数と最小保持時間（ヒステリシス）を満たした場合のみ遷移する。
 */
export const evaluateQuotaTransition = (
  prevState,
  observation,
  {
    nowMs = Date.now(),
    consecutiveLimit = DEFAULT_QUOTA_CONSECUTIVE_LIMIT,
    consecutiveClear = DEFAULT_QUOTA_CONSECUTIVE_CLEAR,
    minHoldMs = DEFAULT_QUOTA_MIN_HOLD_MS,
  } = {}
) => {
  const prev = prevState || defaultState();
  const observedLimited = Boolean(observation?.matched);
  const observedLabel = observedLimited ? redactSecrets(observation?.matchedLabel || 'unknown', 80) : '';
  const nowIso = new Date(nowMs).toISOString();
  const lastTransitionMs = prev.lastTransitionAt ? Date.parse(prev.lastTransitionAt) : Number.NaN;
  const holdSatisfied =
    minHoldMs <= 0 || !Number.isFinite(lastTransitionMs) || nowMs - lastTransitionMs >= minHoldMs;

  let nextState = prev.state === 'limited' ? 'limited' : 'normal';
  let matchedLabel = prev.matchedLabel || '';
  let consecutiveMatches = observedLimited ? prev.consecutiveMatches + 1 : 0;
  let consecutiveClears = observedLimited ? 0 : prev.consecutiveClears + 1;
  let transitioned = false;
  let lastTransitionAt = prev.lastTransitionAt || null;

  if (nextState === 'normal' && observedLimited) {
    if (consecutiveMatches >= consecutiveLimit && holdSatisfied) {
      nextState = 'limited';
      matchedLabel = observedLabel;
      lastTransitionAt = nowIso;
      transitioned = true;
    }
  } else if (nextState === 'limited' && !observedLimited) {
    if (consecutiveClears >= consecutiveClear && holdSatisfied) {
      nextState = 'normal';
      matchedLabel = '';
      lastTransitionAt = nowIso;
      transitioned = true;
    }
  } else if (nextState === 'limited' && observedLimited && observedLabel) {
    matchedLabel = observedLabel;
  }

  return {
    transitioned,
    from: prev.state === 'limited' ? 'limited' : 'normal',
    to: nextState,
    state: {
      ...prev,
      state: nextState,
      matchedLabel,
      consecutiveMatches,
      consecutiveClears,
      updatedAt: nowIso,
      lastTransitionAt,
    },
  };
};

export const defaultExecFileNotifier = (cmd, args, { timeoutMs = DEFAULT_QUOTA_NOTIFY_TIMEOUT_MS, env = process.env } = {}) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { shell: false, timeout: timeoutMs, env }, (err, stdout, stderr) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
    });
  });

export const buildPcDoneNotifyArgs = ({ to, matchedLabel, snippet, nowMs = Date.now() }) => {
  const status = to === 'limited' ? 'quota_limited' : 'quota_recovered';
  const jobId = `gemini-quota-${to}-${Math.floor(nowMs / 1000)}`;
  const rawSummary =
    to === 'limited'
      ? `Gemini 上限/フォールバックバナーを検知しました (pattern: ${matchedLabel || 'unknown'})${snippet ? ` — ${snippet}` : ''}`
      : 'Gemini 上限/フォールバックバナーの解消を確認しました';
  const summary = redactSecrets(rawSummary, 240);
  return [
    '--job-id',
    jobId,
    '--harness',
    'gemini-approver-daemon',
    '--status',
    status,
    '--summary',
    summary,
  ];
};

export const createQuotaMonitor = (
  config,
  {
    collectFn = collectQuotaBannerCandidates,
    execFileFn = defaultExecFileNotifier,
    warn = console.warn,
    nowFn = () => Date.now(),
    baseEnv = process.env,
  } = {}
) => {
  let state = null;
  let initialized = false;

  const ensureLoaded = async () => {
    if (!initialized) {
      state = await loadQuotaState(config.stateFile);
      initialized = true;
    }
    return state;
  };

  return {
    async checkPage(page) {
      if (!config?.enabled) {
        return { checked: false, reason: 'disabled', transitioned: false };
      }
      const nowMs = nowFn();
      const prev = await ensureLoaded();
      const candidates = await collectFn(page);
      const observation = matchQuotaBannerText(candidates, config.patterns);
      const evaluated = evaluateQuotaTransition(prev, observation, {
        nowMs,
        consecutiveLimit: config.consecutiveLimit,
        consecutiveClear: config.consecutiveClear,
        minHoldMs: config.minHoldMs,
      });

      state = evaluated.state;
      let notifyResult = { sent: false, reason: 'no-transition' };

      if (evaluated.transitioned) {
        if (!config.notifyEnabled) {
          notifyResult = { sent: false, reason: 'notify-disabled' };
          state.lastNotifyStatus = 'disabled';
        } else if (!config.notifyCmd) {
          warn('[quota-monitor] Notify enabled but GEMINI_APPROVER_QUOTA_NOTIFY_CMD is empty; skipping notification.');
          notifyResult = { sent: false, reason: 'no-notify-cmd' };
          state.lastNotifyStatus = 'no-cmd';
        } else {
          const args = buildPcDoneNotifyArgs({
            to: evaluated.to,
            matchedLabel: state.matchedLabel,
            snippet: observation.snippet,
            nowMs,
          });
          try {
            await execFileFn(config.notifyCmd, args, {
              timeoutMs: config.notifyTimeoutMs,
              env: baseEnv,
            });
            notifyResult = { sent: true, reason: 'ok' };
            state.lastNotifiedAt = new Date(nowMs).toISOString();
            state.lastNotifyStatus = 'ok';
          } catch (err) {
            const safeMsg = redactSecrets(err?.message || String(err), 160);
            warn(`[quota-monitor] Failed to send quota transition notification (${config.notifyCmd}): ${safeMsg}`);
            notifyResult = { sent: false, reason: err?.code === 'ENOENT' ? 'cmd-not-found' : 'notify-failed' };
            state.lastNotifyStatus = notifyResult.reason;
          }
        }
      }

      try {
        await saveQuotaState(config.stateFile, state);
      } catch (err) {
        warn(
          `[quota-monitor] Failed to persist quota state: ${redactSecrets(err?.message || String(err), 160)}`
        );
      }

      return {
        checked: true,
        transitioned: evaluated.transitioned,
        from: evaluated.from,
        to: evaluated.to,
        matchedLabel: state.matchedLabel,
        notifyResult,
      };
    },
    getState() {
      return state ? { ...state } : defaultState();
    },
  };
};
