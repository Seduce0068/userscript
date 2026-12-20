#!/usr/bin/env node
import { access, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { appendAuditEntry, redactSecrets } from './audit.mjs';
import { loadBrowserScannerInitScript } from './browser-scanner.mjs';
import { createNotifier } from './notifier.mjs';
import { classifyApprovalCard, detectAuthLost, parseDaemonConfig } from './policy.mjs';

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

const fileExists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const collectSidebarThreads = async (page, limit) => {
  return page.evaluate((maxItems) => {
    const anchors = Array.from(document.querySelectorAll('a[href^="/app/"]'));
    const seen = new Set();
    const threads = [];
    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      if (!href || href === '/app' || href === '/app/' || seen.has(href)) continue;
      seen.add(href);
      const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const hasSpinner = Boolean(
        a.querySelector('[role="progressbar"], .loading, .spinner, mat-spinner, svg.animate-spin')
      );
      threads.push({
        href,
        title: text.slice(0, 120),
        active: hasSpinner,
      });
      if (threads.length >= maxItems) break;
    }
    return threads;
  }, limit);
};

const scanPageCards = async (page) => {
  return page.evaluate(() => {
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
};

const clickVerifiedCard = async (page, fingerprint, settleMs) => {
  await sleep(settleMs);
  return page.evaluate((targetFingerprint) => {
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
};

const processCurrentPage = async (page, config, notifier, handledClicks) => {
  const url = page.url();
  const pageTitle = await page.title().catch(() => '');
  const bodySnippet = await page
    .evaluate(() => (document.body?.innerText || '').slice(0, 800))
    .catch(() => '');

  const auth = detectAuthLost(url, bodySnippet);
  if (auth.authLost) {
    await appendAuditEntry(config.auditLogPath, {
      event: 'auth-lost',
      reason: auth.reason,
      url,
    });
    await notifier.notify({
      event: 'auth-lost',
      dedupKey: `auth-lost:${auth.reason}`,
      title: 'Gemini 監視デーモン: 再ログインが必要です',
      body: `認証切れを検知したため巡回を停止しました (${auth.reason})。--login-only で再ログインしてください。`,
      url,
      reason: auth.reason,
    });
    return { authLost: true, cardCount: 0 };
  }

  const paused = await fileExists(config.pauseFile);
  const cards = await scanPageCards(page);

  for (const card of cards) {
    const decision = classifyApprovalCard(card, config, { paused });
    const excerpt = redactSecrets(card.codeText || card.bodyText, 240);

    if (decision.action === 'auto-allow') {
      if (handledClicks.has(card.fingerprint)) {
        continue;
      }
      const clickResult = await clickVerifiedCard(page, card.fingerprint, config.settleMs);
      if (clickResult.clicked) {
        handledClicks.add(card.fingerprint);
      }
      await appendAuditEntry(config.auditLogPath, {
        event: clickResult.clicked ? 'auto-approved' : 'auto-approve-aborted',
        kind: card.kind,
        fingerprint: card.fingerprint,
        reason: clickResult.clicked ? decision.reason : clickResult.reason,
        matchedPattern: decision.matchedPattern,
        url,
        threadTitle: pageTitle,
        excerpt,
      });
      continue;
    }

    const notifyResult = await notifier.notify({
      event: 'approval-pending',
      dedupKey: `pending:${card.fingerprint}`,
      fingerprint: card.fingerprint,
      title: `Gemini 承認待ち (${card.kind})`,
      body: `[${decision.reason}] ${pageTitle || 'Gemini'} — ${excerpt}`,
      url,
      reason: decision.reason,
    });

    if (notifyResult.reason !== 'deduplicated') {
      await appendAuditEntry(config.auditLogPath, {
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

  return { authLost: false, cardCount: cards.length };
};

export const runDaemon = async (env = process.env, argv = process.argv.slice(2)) => {
  const config = parseDaemonConfig(env, argv);
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  await mkdir(config.profileDir, { recursive: true, mode: 0o700 });

  const initScript = await loadBrowserScannerInitScript();
  const notifier = createNotifier({
    notifyCmd: config.notifyCmd,
    timeoutMs: config.notifyTimeoutMs,
    ttlMs: config.notifyTtlMs,
    baseEnv: env,
  });

  const context = await chromium.launchPersistentContext(config.profileDir, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });

  let stopping = false;
  const requestStop = () => {
    stopping = true;
  };
  process.once('SIGINT', requestStop);
  process.once('SIGTERM', requestStop);

  try {
    await context.addInitScript(initScript);
    const page = context.pages()[0] || (await context.newPage());
    await page.goto(config.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    if (config.loginOnly) {
      console.info(
        `[gemini-approver-daemon] Login mode active. Complete Google sign-in in the browser window, then close the window to save profile at ${config.profileDir}.`
      );
      await new Promise((resolveClose) => {
        context.once('close', resolveClose);
      });
      return 0;
    }

    await appendAuditEntry(config.auditLogPath, {
      event: 'daemon-started',
      mode: config.mode,
      sweepLimit: config.sweepLimit,
      pollIntervalMs: config.pollIntervalMs,
    });

    const handledClicks = new Set();
    let sweepCursor = 0;

    while (!stopping) {
      const currentResult = await processCurrentPage(page, config, notifier, handledClicks);
      if (currentResult.authLost) {
        return 2;
      }

      const threads = await collectSidebarThreads(page, config.sweepLimit);
      const activeThreads = threads.filter((t) => t.active);
      const targets =
        activeThreads.length > 0
          ? activeThreads
          : threads.length > 0
            ? [threads[sweepCursor++ % threads.length]]
            : [];

      for (const target of targets) {
        if (stopping) break;
        const targetUrl = new URL(target.href, config.baseUrl).toString();
        if (page.url() !== targetUrl) {
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
          await sleep(1000);
        }
        const res = await processCurrentPage(page, config, notifier, handledClicks);
        if (res.authLost) {
          return 2;
        }
      }

      if (config.once) {
        break;
      }
      await sleep(config.pollIntervalMs);
    }

    return 0;
  } finally {
    await context.close().catch(() => {});
  }
};

const isDirectRun =
  Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  runDaemon()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error('[gemini-approver-daemon] Fatal error:', err?.message || err);
      process.exitCode = 1;
    });
}
