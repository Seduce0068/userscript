#!/usr/bin/env node
import { access, chmod, mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendAuditEntry, redactSecrets } from './audit.mjs';
import { loadBrowserScannerInitScript } from './browser-scanner.mjs';
import { createNotifier, NotificationDeduplicator } from './notifier.mjs';
import { classifyApprovalCard, detectAuthLost, parseDaemonConfig } from './policy.mjs';
import { createQuotaMonitor, parseQuotaMonitorConfig } from './quota-monitor.mjs';

export const DEFAULT_CLICK_COOLDOWN_MS = 60 * 1000;

const isClickOnCooldown = (handledClicks, key, nowMs = Date.now(), cooldownMs = DEFAULT_CLICK_COOLDOWN_MS) => {
  if (!handledClicks) return false;
  if (handledClicks instanceof Map) {
    const expiresAt = handledClicks.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= nowMs) {
      handledClicks.delete(key);
      return false;
    }
    return true;
  }
  return handledClicks.has(key);
};

const markClickHandled = (handledClicks, key, nowMs = Date.now(), cooldownMs = DEFAULT_CLICK_COOLDOWN_MS) => {
  if (!handledClicks) return;
  if (handledClicks instanceof Map) {
    handledClicks.set(key, nowMs + Math.max(0, cooldownMs));
    return;
  }
  handledClicks.add(key);
};

export const withSweepTimeout = async (fn, timeoutMs, label = 'sweep', { parentSignal } = {}) => {
  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn(controller.signal)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${timeoutMs}ms`);
          err.name = 'SweepTimeoutError';
          controller.abort(err);
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
};

export const boundedCloseContext = async (context, timeoutMs = 5000) => {
  if (!context) return { ok: true, timedOut: false };
  try {
    await withSweepTimeout(() => context.close(), timeoutMs, 'context.close');
    return { ok: true, timedOut: false };
  } catch (err) {
    const timedOut = err?.name === 'SweepTimeoutError';
    console.error(
      `[gemini-approver-daemon] context.close ${timedOut ? 'timed out' : 'failed'}: ${redactSecrets(err?.message || String(err), 200)}`
    );
    return { ok: false, timedOut, error: err };
  }
};

export const FLAG_NAV_WAIT_MS = 6000;
export const DEFAULT_NAV_WAIT_MS = 2500;
export const NAV_WAIT_POLL_MS = 500;

export const waitForConfirmationCard = async (
  page,
  {
    timeoutMs = DEFAULT_NAV_WAIT_MS,
    intervalMs = NAV_WAIT_POLL_MS,
    signal,
    scanFn = scanPageCards,
    sleepFn = abortableSleep,
  } = {}
) => {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (!signal?.aborted) {
    if (typeof page?.isClosed === 'function' && page.isClosed()) {
      return { found: false, aborted: true };
    }
    const cards = await scanFn(page);
    if (Array.isArray(cards) && cards.length > 0) {
      return { found: true, cards };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { found: false, aborted: false };
    }
    await sleepFn(Math.min(intervalMs, remaining), signal);
  }
  return { found: false, aborted: true };
};

export const abortableSleep = (ms, signal) =>
  new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolvePromise();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolvePromise();
    }, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

/**
 * Fail-Closed PAUSE キルスイッチ判定。
 * ENOENT のみ「未停止」とみなし、ファイル存在・EACCES・その他エラーはすべて paused=true に倒す。
 */
export const isPauseActive = async (pauseFile) => {
  try {
    await access(pauseFile);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return false;
    }
    return true;
  }
};

const hasMarkerFile = async (markerFile) => {
  try {
    await access(markerFile);
    return true;
  } catch (err) {
    return !(err && err.code === 'ENOENT');
  }
};

const safeWriteMarkerFile = async (markerFile, content, auditLogPath) => {
  try {
    await mkdir(dirname(markerFile), { recursive: true, mode: 0o700 });
    await writeFile(markerFile, content, { encoding: 'utf8', mode: 0o600 });
    try {
      await chmod(markerFile, 0o600);
    } catch {
      // Ignore on filesystems without POSIX chmod.
    }
    return true;
  } catch (err) {
    await appendAuditEntry(auditLogPath, {
      event: 'marker-write-failed',
      error: redactSecrets(err?.message || String(err), 200),
    }).catch(() => {});
    return false;
  }
};

export const clearMarkerFile = async (markerFile, auditLogPath = null, { unlinkFn = unlink } = {}) => {
  if (!markerFile) return true;
  try {
    await unlinkFn(markerFile);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return true;
    }
    const safeError = redactSecrets(err?.message || String(err), 200);
    console.error('[gemini-approver-daemon] Failed to clear marker file:', safeError);
    if (auditLogPath) {
      await safeAudit(auditLogPath, {
        event: 'marker-clear-failed',
        code: typeof err?.code === 'string' ? err.code : '',
        error: safeError,
      });
    }
    return false;
  }
};

const ensurePrivateDir = async (dirPath) => {
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  try {
    await chmod(dirPath, 0o700);
  } catch {
    // Ignore on filesystems without POSIX chmod.
  }
};

const safeAudit = async (auditLogPath, entry) => {
  try {
    await appendAuditEntry(auditLogPath, entry);
    return true;
  } catch (err) {
    console.error(
      '[gemini-approver-daemon] Audit write failed:',
      redactSecrets(err?.message || String(err), 200)
    );
    return false;
  }
};

const safeNotify = async (notifier, auditLogPath, payload) => {
  try {
    return await notifier.notify(payload);
  } catch (err) {
    const safeError = redactSecrets(err?.message || String(err), 200);
    await safeAudit(auditLogPath, {
      event: 'notify-failed',
      targetEvent: payload?.event || 'unknown',
      fingerprint: payload?.fingerprint || '',
      error: safeError,
    });
    return { sent: false, reason: 'notify-failed', error: safeError };
  }
};

/**
 * 巡回対象スレッドを決定する。
 * active 判定（スピナー等）が一部スレッドに張り付いても他スレッドが餓死しないよう、
 * active スレッドを優先しつつ毎周期必ずラウンドロビンで非 active スレッドを 1 件混ぜる。
 */
export const selectSweepTargets = (threads, cursor = 0, options = {}) => {
  if (!Array.isArray(threads) || threads.length === 0) {
    return { targets: [], nextCursor: 0, didRoundRobin: false };
  }

  const {
    nowMs = Date.now(),
    lastRoundRobinAtMs = 0,
    roundRobinIntervalMs = 0,
    lastVisitedByHref = null,
    activeSweepIntervalMs = 0,
    skipRoundRobinWhenFlagged = false,
  } = options;

  const len = threads.length;
  const start = ((cursor % len) + len) % len;
  const flaggedThreads = threads.filter((t) => t?.flagged);
  const activeThreads = threads.filter((t) => t?.active && !t?.flagged);
  const targets = [];
  const seen = new Set();

  for (const t of flaggedThreads) {
    if (!t?.href || seen.has(t.href)) continue;
    seen.add(t.href);
    targets.push(t);
  }

  for (const t of activeThreads) {
    if (!t?.href || seen.has(t.href)) continue;
    if (lastVisitedByHref && activeSweepIntervalMs > 0) {
      const lastAt = lastVisitedByHref.get(t.href);
      if (lastAt !== undefined && nowMs - lastAt < activeSweepIntervalMs) {
        seen.add(t.href);
        continue;
      }
    }
    seen.add(t.href);
    targets.push(t);
  }

  const roundRobinAllowed =
    (!skipRoundRobinWhenFlagged || flaggedThreads.length === 0) &&
    (roundRobinIntervalMs <= 0 || nowMs - lastRoundRobinAtMs >= roundRobinIntervalMs);

  let nextCursor = start;
  let didRoundRobin = false;
  if (roundRobinAllowed) {
    nextCursor = (start + 1) % len;
    for (let offset = 0; offset < len; offset += 1) {
      const idx = (start + offset) % len;
      const candidate = threads[idx];
      if (!candidate?.href || seen.has(candidate.href)) continue;
      seen.add(candidate.href);
      targets.push(candidate);
      nextCursor = (idx + 1) % len;
      didRoundRobin = true;
      break;
    }
  }

  return { targets, nextCursor, didRoundRobin };
};

export const SIDEBAR_FLAG_LIGATURES = ['flag', 'outlined_flag', 'flag_circle', 'priority_high'];
export const SIDEBAR_PROGRESS_LIGATURES = ['progress_activity'];
export const SIDEBAR_ACTIVE_LIGATURES = [
  ...SIDEBAR_FLAG_LIGATURES,
  ...SIDEBAR_PROGRESS_LIGATURES,
];

const SIDEBAR_SPINNER_SELECTOR =
  '[role="progressbar"], .loading, .spinner, mat-spinner, svg.animate-spin';
const SIDEBAR_ICON_SELECTOR = 'span[aria-hidden="true"], mat-icon';

export const getSidebarIndicatorState = (anchor, options = {}) => {
  const flagLigatures = options.flagLigatures || SIDEBAR_FLAG_LIGATURES;
  const progressLigatures = options.progressLigatures || SIDEBAR_PROGRESS_LIGATURES;
  if (!anchor || typeof anchor.querySelector !== 'function') {
    return { flagged: false, active: false };
  }
  const parent = anchor.parentElement;
  const scope =
    parent &&
    typeof parent.querySelectorAll === 'function' &&
    parent.querySelectorAll('a[href^="/app/"]').length === 1
      ? parent
      : anchor;

  let active = Boolean(scope.querySelector(SIDEBAR_SPINNER_SELECTOR));
  let flagged = false;

  if (typeof scope.querySelectorAll === 'function') {
    const flagSet = new Set(flagLigatures);
    const progressSet = new Set(progressLigatures);
    const icons = Array.from(scope.querySelectorAll(SIDEBAR_ICON_SELECTOR));
    for (const el of icons) {
      const token = (el.textContent || '').trim();
      if (flagSet.has(token)) {
        flagged = true;
      } else if (progressSet.has(token)) {
        active = true;
      }
    }
  }
  return { flagged, active };
};

export const hasSidebarActiveIndicator = (anchor) => {
  const state = getSidebarIndicatorState(anchor);
  return state.flagged || state.active;
};

const collectSidebarThreads = async (page, limit) => {
  try {
    return await page.evaluate(
      ({ maxItems, flagLigatures, progressLigatures, spinnerSelector, iconSelector }) => {
        const flagSet = new Set(flagLigatures);
        const progressSet = new Set(progressLigatures);
        const anchors = Array.from(document.querySelectorAll('a[href^="/app/"]'));
        const seen = new Set();
        const threads = [];
        for (const a of anchors) {
          const href = a.getAttribute('href') || '';
          if (!href || href === '/app' || href === '/app/' || seen.has(href)) continue;
          seen.add(href);
          const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
          const parent = a.parentElement;
          const scope =
            parent && parent.querySelectorAll('a[href^="/app/"]').length === 1 ? parent : a;
          let active = Boolean(scope.querySelector(spinnerSelector));
          let flagged = false;
          const icons = Array.from(scope.querySelectorAll(iconSelector));
          for (const el of icons) {
            const token = (el.textContent || '').trim();
            if (flagSet.has(token)) {
              flagged = true;
            } else if (progressSet.has(token)) {
              active = true;
            }
          }
          threads.push({
            href,
            title: text.slice(0, 120),
            flagged,
            active,
          });
          if (threads.length >= maxItems) break;
        }
        return threads;
      },
      {
        maxItems: limit,
        flagLigatures: SIDEBAR_FLAG_LIGATURES,
        progressLigatures: SIDEBAR_PROGRESS_LIGATURES,
        spinnerSelector: SIDEBAR_SPINNER_SELECTOR,
        iconSelector: SIDEBAR_ICON_SELECTOR,
      }
    );
  } catch {
    return [];
  }
};

const scanPageCards = async (page) => {
  try {
    return await page.evaluate(() => {
      const core = globalThis.__geminiApprovalCore;
      if (!core || typeof core.scanConfirmationCards !== 'function') {
        return [];
      }
      const matches = core.scanConfirmationCards(document, window);
      return matches.map((m) => ({
        kind: m.kind,
        allowLabel: m.allowLabel,
        bodyText: m.bodyText,
        codeText: m.codeText,
        fingerprint: m.fingerprint,
      }));
    });
  } catch {
    return [];
  }
};

export const clickVerifiedCard = async (
  page,
  fingerprint,
  settleMs,
  { pauseFile, signal, checkPaused = isPauseActive } = {}
) => {
  await abortableSleep(settleMs, signal);
  if (signal?.aborted) {
    return { clicked: false, reason: 'aborted' };
  }
  if (pauseFile && (await checkPaused(pauseFile))) {
    return { clicked: false, reason: 'paused-kill-switch' };
  }
  if (signal?.aborted) {
    return { clicked: false, reason: 'aborted' };
  }
  try {
    return await page.evaluate((targetFingerprint) => {
      const core = globalThis.__geminiApprovalCore;
      if (!core || typeof core.scanConfirmationCards !== 'function') {
        return { clicked: false, reason: 'core-missing' };
      }
      const matches = core.scanConfirmationCards(document, window);
      const hit = matches.find((m) => m.fingerprint === targetFingerprint);
      if (!hit) {
        return { clicked: false, reason: 'card-disappeared-on-revalidation' };
      }
      hit.allowBtn.click();
      return { clicked: true, reason: 'ok' };
    }, fingerprint);
  } catch {
    return { clicked: false, reason: 'evaluate-failed' };
  }
};

export const isAuthenticatedGeminiPage = (url, bodySnippet) => {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.hostname.toLowerCase() !== 'gemini.google.com') return false;
  } catch {
    return false;
  }
  if (detectAuthLost(url, bodySnippet).authLost) return false;
  return /new chat|新しいチャット/i.test(String(bodySnippet || ''));
};

export const processCurrentPage = async (
  page,
  config,
  notifier,
  handledClicks,
  {
    signal,
    auditDedup = new NotificationDeduplicator(config.notifyTtlMs),
    checkPaused = isPauseActive,
    scanCards = scanPageCards,
    clickCard = clickVerifiedCard,
    clearMarker = clearMarkerFile,
    quotaMonitor = null,
  } = {}
) => {
  const url = page.url();
  const pageTitle = await page.title().catch(() => '');
  const bodySnippet = await page
    .evaluate(() => (document.body?.innerText || '').slice(0, 800))
    .catch(() => '');

  const auth = detectAuthLost(url, bodySnippet);
  if (auth.authLost) {
    if (signal?.aborted) {
      return { authLost: false, exitCode: 0, cardCount: 0, aborted: true };
    }
    const alreadyNotified = config.authLostMarkerFile
      ? await hasMarkerFile(config.authLostMarkerFile)
      : false;

    await safeAudit(config.auditLogPath, {
      event: 'auth-lost',
      reason: auth.reason,
      url,
      suppressedByMarker: alreadyNotified,
    });

    if (alreadyNotified) {
      return { authLost: true, exitCode: 2, cardCount: 0 };
    }
    if (signal?.aborted) {
      return { authLost: false, exitCode: 0, cardCount: 0, aborted: true };
    }

    const notifyRes = await safeNotify(notifier, config.auditLogPath, {
      event: 'auth-lost',
      dedupKey: `auth-lost:${auth.reason}`,
      title: 'Gemini 監視デーモン: 再ログインが必要です',
      body: `認証切れを検知したため巡回を停止しました (${auth.reason})。--login-only で再ログインしてください。`,
      url,
      reason: auth.reason,
    });

    if (signal?.aborted) {
      return { authLost: false, exitCode: 0, cardCount: 0, aborted: true };
    }

    if (notifyRes.sent === true) {
      if (config.authLostMarkerFile) {
        await safeWriteMarkerFile(
          config.authLostMarkerFile,
          `${new Date().toISOString()} ${auth.reason}\n`,
          config.auditLogPath
        );
      }
      return { authLost: true, exitCode: 2, cardCount: 0 };
    }

    const exitCode = notifyRes.reason === 'notify-failed' ? 1 : 2;
    return { authLost: true, exitCode, cardCount: 0 };
  }

  if (signal?.aborted) {
    return { authLost: false, exitCode: 0, cardCount: 0, aborted: true };
  }
  let markerClearFailed = false;
  if (config.authLostMarkerFile && isAuthenticatedGeminiPage(url, bodySnippet)) {
    const cleared = await clearMarker(config.authLostMarkerFile, config.auditLogPath);
    if (!cleared) {
      markerClearFailed = true;
    }
  }

  if (quotaMonitor && typeof quotaMonitor.checkPage === 'function' && !signal?.aborted) {
    try {
      await quotaMonitor.checkPage(page);
    } catch (err) {
      console.warn(
        `[gemini-approver-daemon] Quota monitor check failed (ignored): ${redactSecrets(err?.message || String(err), 160)}`
      );
    }
  }

  const cards = await scanCards(page);

  for (const card of cards) {
    if (signal?.aborted) break;
    const paused = await checkPaused(config.pauseFile);
    const decision = classifyApprovalCard(card, config, { paused });
    const excerpt = redactSecrets(card.codeText || card.bodyText, 240);

    if (decision.action === 'auto-allow') {
      const clickKey = `${url}|${card.fingerprint}`;
      if (isClickOnCooldown(handledClicks, clickKey, Date.now(), config.clickCooldownMs ?? DEFAULT_CLICK_COOLDOWN_MS)) {
        continue;
      }
      if (signal?.aborted) break;
      // Pre-click audit: if audit logging itself fails, fail closed and do NOT click.
      const preAuditOk = await safeAudit(config.auditLogPath, {
        event: 'auto-approve-attempt',
        kind: card.kind,
        fingerprint: card.fingerprint,
        reason: decision.reason,
        matchedPattern: decision.matchedPattern,
        url,
        threadTitle: pageTitle,
        excerpt,
      });
      if (!preAuditOk) {
        continue;
      }

      if (signal?.aborted) break;
      const clickResult = await clickCard(page, card.fingerprint, config.settleMs, {
        pauseFile: config.pauseFile,
        signal,
        checkPaused,
      });
      if (clickResult.clicked) {
        markClickHandled(handledClicks, clickKey, Date.now(), config.clickCooldownMs ?? DEFAULT_CLICK_COOLDOWN_MS);
      }
      if (signal?.aborted) break;
      await safeAudit(config.auditLogPath, {
        event: clickResult.clicked ? 'auto-approved' : 'auto-approve-aborted',
        kind: card.kind,
        fingerprint: card.fingerprint,
        reason: clickResult.clicked ? decision.reason : clickResult.reason,
        matchedPattern: decision.matchedPattern,
        url,
        threadTitle: pageTitle,
        excerpt,
      });
      if (!clickResult.clicked && clickResult.reason === 'paused-kill-switch') {
        await safeNotify(notifier, config.auditLogPath, {
          event: 'approval-pending',
          dedupKey: `pending:${card.fingerprint}`,
          fingerprint: card.fingerprint,
          title: `Gemini 承認待ち (${card.kind})`,
          body: `[paused-kill-switch] ${pageTitle || 'Gemini'} — ${excerpt}`,
          url,
          reason: 'paused-kill-switch',
        });
      }
      continue;
    }

    if (signal?.aborted) break;
    const notifyResult = await safeNotify(notifier, config.auditLogPath, {
      event: 'approval-pending',
      dedupKey: `pending:${card.fingerprint}`,
      fingerprint: card.fingerprint,
      title: `Gemini 承認待ち (${card.kind})`,
      body: `[${decision.reason}] ${pageTitle || 'Gemini'} — ${excerpt}`,
      url,
      reason: decision.reason,
    });

    const shouldAudit =
      notifyResult.reason === 'no-notify-cmd'
        ? auditDedup.shouldNotify(`audit-pending:${card.fingerprint}`)
        : notifyResult.reason !== 'deduplicated';

    if (shouldAudit) {
      await safeAudit(config.auditLogPath, {
        event: 'notify-only',
        kind: card.kind,
        fingerprint: card.fingerprint,
        reason: decision.reason,
        matchedPattern: decision.matchedPattern,
        notified: notifyResult.sent,
        notifyReason: notifyResult.reason,
        url,
        threadTitle: pageTitle,
        excerpt,
      });
    }
  }

  return {
    authLost: false,
    exitCode: 0,
    cardCount: cards.length,
    ...(markerClearFailed ? { markerClearFailed: true } : {}),
  };
};

export const runDaemon = async (env = process.env, argv = process.argv.slice(2)) => {
  const config = parseDaemonConfig(env, argv);
  await ensurePrivateDir(config.stateDir);
  await ensurePrivateDir(config.profileDir);

  const stopController = new AbortController();
  const requestStop = () => {
    stopController.abort();
  };
  process.once('SIGINT', requestStop);
  process.once('SIGTERM', requestStop);

  let context = null;
  try {
    const initScript = await loadBrowserScannerInitScript();
    const notifier = createNotifier({
      notifyCmd: config.notifyCmd,
      timeoutMs: config.notifyTimeoutMs,
      ttlMs: config.notifyTtlMs,
      baseEnv: env,
    });
    const auditDedup = new NotificationDeduplicator(config.notifyTtlMs);
    let quotaMonitor = null;
    try {
      quotaMonitor = createQuotaMonitor(parseQuotaMonitorConfig(env, config.stateDir), {
        baseEnv: env,
      });
    } catch (err) {
      console.warn(
        `[gemini-approver-daemon] Quota monitor init failed (disabled): ${redactSecrets(err?.message || String(err), 160)}`
      );
    }

    const { chromium } = await import('playwright');
    context = await chromium.launchPersistentContext(config.profileDir, {
      headless: false,
      chromiumSandbox: config.chromiumSandbox,
      viewport: { width: 1280, height: 900 },
    });

    await context.addInitScript(initScript);
    const page = context.pages()[0] || (await context.newPage());
    await page.goto(config.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    if (config.loginOnly) {
      console.info(
        `[gemini-approver-daemon] Login mode active. Complete Google sign-in in the browser window, then close the window to save profile at ${config.profileDir}.`
      );
      let sawAuthenticated = false;
      const checkAuthStatus = async () => {
        if (page.isClosed()) return;
        const curUrl = page.url();
        const snippet = await page
          .evaluate(() => (document.body?.innerText || '').slice(0, 800))
          .catch(() => '');
        if (isAuthenticatedGeminiPage(curUrl, snippet)) {
          sawAuthenticated = true;
        }
      };

      let pollAuthTimer = null;
      const closePromise = new Promise((resolveClose) => {
        const onAbort = () => {
          if (pollAuthTimer !== null) {
            clearInterval(pollAuthTimer);
            pollAuthTimer = null;
          }
          boundedCloseContext(context, 5000).finally(resolveClose);
        };
        if (stopController.signal.aborted) {
          onAbort();
          return;
        }
        stopController.signal.addEventListener('abort', onAbort, { once: true });
        context.once('close', () => {
          stopController.signal.removeEventListener('abort', onAbort);
          resolveClose();
        });
      });

      pollAuthTimer = setInterval(() => {
        checkAuthStatus().catch(() => {});
      }, 2000);
      await checkAuthStatus();
      await closePromise;
      if (pollAuthTimer !== null) {
        clearInterval(pollAuthTimer);
        pollAuthTimer = null;
      }

      if (sawAuthenticated && config.authLostMarkerFile) {
        const cleared = await clearMarkerFile(config.authLostMarkerFile, config.auditLogPath);
        if (!cleared) {
          console.error(
            '[gemini-approver-daemon] Login succeeded, but failed to clear auth-lost marker file; manual cleanup may be required.'
          );
          return 1;
        }
      }
      return 0;
    }

    await safeAudit(config.auditLogPath, {
      event: 'daemon-started',
      mode: config.mode,
      sweepLimit: config.sweepLimit,
      pollIntervalMs: config.pollIntervalMs,
      sweepTimeoutMs: config.sweepTimeoutMs,
      roundRobinIntervalMs: config.roundRobinIntervalMs,
      activeSweepIntervalMs: config.activeSweepIntervalMs,
      sidebarRefreshIntervalMs: config.sidebarRefreshIntervalMs,
    });

    const handledClicks = new Map();
    const lastVisitedByHref = new Map();
    let lastRoundRobinAtMs = 0;
    let lastSidebarRefreshAtMs = Date.now();
    let sweepCursor = 0;

    while (!stopController.signal.aborted) {
      if (page.isClosed()) {
        return 1;
      }

      const sweepStartedAt = Date.now();
      let sweepOutcome;
      try {
        sweepOutcome = await withSweepTimeout(
          async (sweepSignal) => {
            const currentResult = await processCurrentPage(page, config, notifier, handledClicks, {
              signal: sweepSignal,
              auditDedup,
              quotaMonitor,
            });
            if (currentResult.authLost) {
              return { exitCode: currentResult.exitCode };
            }
            if (sweepSignal.aborted) return null;

            const threads = await collectSidebarThreads(page, config.sweepLimit);
            if (sweepSignal.aborted) return null;
            const nowMs = Date.now();
            const { targets, nextCursor, didRoundRobin } = selectSweepTargets(threads, sweepCursor, {
              nowMs,
              lastRoundRobinAtMs,
              roundRobinIntervalMs: config.roundRobinIntervalMs,
              lastVisitedByHref,
              activeSweepIntervalMs: config.activeSweepIntervalMs,
              skipRoundRobinWhenFlagged: false,
            });
            sweepCursor = nextCursor;
            if (didRoundRobin) {
              lastRoundRobinAtMs = nowMs;
            }
            if (!sweepSignal.aborted && nowMs - lastSidebarRefreshAtMs >= config.sidebarRefreshIntervalMs) {
              if (config.debug) {
                console.info('[gemini-approver-daemon] Periodic sidebar refresh goto baseUrl');
              }
              const refreshed = await page
                .goto(config.baseUrl, { waitUntil: 'domcontentloaded', timeout: 10000 })
                .then(() => true)
                .catch((err) => {
                  console.error(
                    '[gemini-approver-daemon] Periodic sidebar refresh failed:',
                    redactSecrets(err?.message || String(err), 200)
                  );
                  return false;
                });
              if (sweepSignal.aborted) return null;
              if (refreshed) {
                lastSidebarRefreshAtMs = Date.now();
              }
            }
            if (config.debug) {
              console.info(
                `[gemini-approver-daemon] Sweep threads=${threads.length} flagged=${threads.filter((t) => t.flagged).length} active=${threads.filter((t) => t.active).length} targets=${JSON.stringify(targets.map((t) => ({ href: t.href, flagged: Boolean(t.flagged), active: Boolean(t.active) })))}`
              );
            }

            for (const target of targets) {
              if (sweepSignal.aborted) break;
              if (page.isClosed()) return { exitCode: 1 };
              const targetUrl = new URL(target.href, config.baseUrl).toString();
              if (page.url() !== targetUrl) {
                const navigated = await page
                  .goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 })
                  .then(() => true)
                  .catch(() => false);
                if (!navigated || sweepSignal.aborted) {
                  continue;
                }
                const waitMs = target.flagged ? FLAG_NAV_WAIT_MS : DEFAULT_NAV_WAIT_MS;
                await waitForConfirmationCard(page, {
                  timeoutMs: waitMs,
                  intervalMs: NAV_WAIT_POLL_MS,
                  signal: sweepSignal,
                });
                if (sweepSignal.aborted) break;
              }
              if (target?.href) {
                lastVisitedByHref.set(target.href, Date.now());
              }
              const res = await processCurrentPage(page, config, notifier, handledClicks, {
                signal: sweepSignal,
                auditDedup,
                quotaMonitor,
              });
              if (res.authLost) {
                return { exitCode: res.exitCode };
              }
            }
            return null;
          },
          config.sweepTimeoutMs,
          'sweep',
          { parentSignal: stopController.signal }
        );
      } catch (err) {
        if (err?.name === 'SweepTimeoutError') {
          const elapsedMs = Date.now() - sweepStartedAt;
          console.error(
            `[gemini-approver-daemon] Sweep timed out after ${elapsedMs}ms (limit=${config.sweepTimeoutMs}ms); exiting for restart.`
          );
          return 1;
        }
        throw err;
      }
      if (sweepOutcome !== null) {
        return sweepOutcome.exitCode;
      }

      if (config.once) {
        break;
      }
      await abortableSleep(config.pollIntervalMs, stopController.signal);
    }

    return 0;
  } finally {
    process.off('SIGINT', requestStop);
    process.off('SIGTERM', requestStop);
    if (context) {
      const closeRes = await boundedCloseContext(context, 5000);
      if (closeRes.timedOut) {
        return 1;
      }
    }
  }
};

const isDirectRun =
  Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  runDaemon()
    .then((code) => {
      process.exit(code ?? 0);
    })
    .catch((err) => {
      console.error(
        '[gemini-approver-daemon] Fatal error:',
        redactSecrets(err?.message || String(err), 200)
      );
      process.exit(1);
    });
}
