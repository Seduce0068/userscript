import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processCurrentPage } from '../src/daemon/gemini-approver-daemon.mjs';
import { parseDaemonConfig } from '../src/daemon/policy.mjs';
import {
  DEFAULT_QUOTA_PATTERNS,
  MAX_BANNER_TEXT_LENGTH,
  buildPcDoneNotifyArgs,
  collectQuotaBannerCandidates,
  createQuotaMonitor,
  evaluateQuotaTransition,
  loadQuotaState,
  matchQuotaBannerText,
  parseQuotaMonitorConfig,
  parseQuotaPatterns,
  saveQuotaState,
} from '../src/daemon/quota-monitor.mjs';

const withTempDir = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), 'quota-monitor-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

// 1. Pattern parsing tests
{
  const warnings = [];
  const warn = (msg) => warnings.push(msg);

  const defaults = parseQuotaPatterns('', { warn });
  assert.equal(defaults.length, DEFAULT_QUOTA_PATTERNS.length);
  assert.equal(warnings.length, 0);

  const custom = parseQuotaPatterns(
    JSON.stringify(['custom limit hit', { label: 'jp-custom', pattern: '暫定制限中', flags: 'ig' }]),
    { warn }
  );
  assert.equal(custom.length, 2);
  assert.equal(custom[0].label, 'custom-1');
  assert.equal(custom[0].regex.test('CUSTOM LIMIT HIT'), true);
  assert.equal(custom[1].label, 'jp-custom');
  assert.equal(custom[1].regex.global, false, 'global flag must be stripped');
  assert.equal(custom[1].regex.test('現在暫定制限中です'), true);

  const badJson = parseQuotaPatterns('{not-json', { warn });
  assert.equal(badJson.length, DEFAULT_QUOTA_PATTERNS.length);
  assert.ok(warnings.length >= 1);

  const badRegexWarnings = [];
  const partialBad = parseQuotaPatterns(
    JSON.stringify(['valid-limit', '[invalid-regex', { label: 'bad-obj' }]),
    { warn: (m) => badRegexWarnings.push(m) }
  );
  assert.equal(partialBad.length, 1);
  assert.equal(partialBad[0].regex.test('valid-limit'), true);
  assert.equal(badRegexWarnings.length, 2);

  const allBad = parseQuotaPatterns(JSON.stringify(['[invalid']), { warn: () => {} });
  assert.equal(allBad.length, DEFAULT_QUOTA_PATTERNS.length);
}

// 2. False-positive prevention in collectQuotaBannerCandidates
{
  const fakeElementsBySelector = {
    '[role="alert"]': [
      {
        innerText: '利用の上限に達しました。後ほどもう一度お試しください。',
        closest: (sel) => (sel.includes('message-content') ? null : null),
        querySelector: () => null,
      },
      {
        innerText: '利用の上限に達しました（チャット本文内の引用）',
        closest: () => ({ tagName: 'MESSAGE-CONTENT' }),
        querySelector: () => null,
      },
      {
        innerText: 'You have reached your usage limit (wrapper containing chat)',
        closest: () => null,
        querySelector: () => ({ tagName: 'USER-QUERY' }),
      },
      {
        innerText: `You have reached your usage limit ${'x'.repeat(MAX_BANNER_TEXT_LENGTH)}`,
        closest: () => null,
        querySelector: () => null,
      },
    ],
    'input-area-v2': [
      {
        innerText: '上限に達しました・17:45にリセットされます 使用状況を表示',
        closest: () => null,
        querySelector: () => null,
      },
    ],
    'form': [
      {
        innerText: '上限に達しました・17:45にリセットされます 使用状況を表示（引用）',
        closest: () => null,
        querySelector: () => ({ tagName: 'MODEL-RESPONSE' }),
      },
    ],
    '[role="status"]': [
      {
        innerText: '上限に達しました・17:45にリセットされます 使用状況を表示（引用）',
        closest: () => ({ tagName: 'MODEL-RESPONSE' }),
        querySelector: () => null,
      },
    ],
  };

  const prevDocument = globalThis.document;
  globalThis.document = {
    querySelectorAll: (sel) => fakeElementsBySelector[sel] || [],
  };
  try {
    const mockPage = {
      evaluate: (fn, arg) => Promise.resolve(fn(arg)),
    };
    const candidates = await collectQuotaBannerCandidates(mockPage);
    assert.deepEqual(candidates, [
      '利用の上限に達しました。後ほどもう一度お試しください。',
      '上限に達しました・17:45にリセットされます 使用状況を表示',
    ]);

    const match = matchQuotaBannerText(candidates);
    assert.equal(match.matched, true);
    assert.equal(match.matchedLabel, 'jp-rate-limit-reached');

    const inputAreaMatch = matchQuotaBannerText([candidates[1]]);
    assert.equal(inputAreaMatch.matched, true);
    assert.equal(inputAreaMatch.matchedLabel, 'jp-limit-reached-bare');

    const usageLinkMatch = matchQuotaBannerText(['上限に達しました 使用状況を表示']);
    assert.equal(usageLinkMatch.matched, true);
    assert.equal(usageLinkMatch.matchedLabel, 'jp-limit-reached-usage-link');

    const bareOnlyMatch = matchQuotaBannerText(['上限に達しました']);
    assert.equal(bareOnlyMatch.matched, false);

    const conversationText = '上限に達しました・17:45にリセットされます 使用状況を表示（引用）';
    assert.equal(
      candidates.includes(conversationText),
      false,
      'conversation body matches must remain excluded'
    );
    assert.equal(matchQuotaBannerText([conversationText]).matched, true);
  } finally {
    globalThis.document = prevDocument;
  }

  // Long text rejected even if passed directly to matchQuotaBannerText
  const longMatch = matchQuotaBannerText([`usage limit reached ${'a'.repeat(MAX_BANNER_TEXT_LENGTH)}`]);
  assert.equal(longMatch.matched, false);

  // English fallback pattern matches
  const fallbackMatch = matchQuotaBannerText(['Switched to a lighter model until limit resets.']);
  assert.equal(fallbackMatch.matched, true);
  assert.equal(fallbackMatch.matchedLabel, 'en-fallback-model');
}

// 3. Hysteresis & edge detection
{
  const t0 = Date.parse('2026-12-23T00:00:00.000Z');
  const opts = { consecutiveLimit: 2, consecutiveClear: 2, minHoldMs: 5 * 60 * 1000 };

  let res = evaluateQuotaTransition(null, { matched: true, matchedLabel: 'en-limit-reached' }, { ...opts, nowMs: t0 });
  assert.equal(res.transitioned, false);
  assert.equal(res.to, 'normal');
  assert.equal(res.state.consecutiveMatches, 1);

  res = evaluateQuotaTransition(res.state, { matched: true, matchedLabel: 'en-limit-reached' }, { ...opts, nowMs: t0 + 1000 });
  assert.equal(res.transitioned, true);
  assert.equal(res.from, 'normal');
  assert.equal(res.to, 'limited');
  assert.equal(res.state.matchedLabel, 'en-limit-reached');

  // Steady limited does not re-transition
  res = evaluateQuotaTransition(res.state, { matched: true, matchedLabel: 'en-limit-reached' }, { ...opts, nowMs: t0 + 2000 });
  assert.equal(res.transitioned, false);
  assert.equal(res.to, 'limited');

  // Two clears inside minHoldMs do NOT flip back yet
  res = evaluateQuotaTransition(res.state, { matched: false }, { ...opts, nowMs: t0 + 30_000 });
  assert.equal(res.transitioned, false);
  assert.equal(res.to, 'limited');
  res = evaluateQuotaTransition(res.state, { matched: false }, { ...opts, nowMs: t0 + 60_000 });
  assert.equal(res.transitioned, false);
  assert.equal(res.to, 'limited');

  // Once minHoldMs elapses, transition to normal succeeds
  res = evaluateQuotaTransition(res.state, { matched: false }, { ...opts, nowMs: t0 + 1000 + 5 * 60 * 1000 });
  assert.equal(res.transitioned, true);
  assert.equal(res.from, 'limited');
  assert.equal(res.to, 'normal');
  assert.equal(res.state.matchedLabel, '');
}

// 4. State file persistence (0600) + reload
await withTempDir(async (dir) => {
  const stateFile = join(dir, 'quota-state.json');
  const saved = {
    state: 'limited',
    matchedLabel: 'jp-rate-limit-reached',
    consecutiveMatches: 3,
    consecutiveClears: 0,
    updatedAt: '2026-12-23T00:00:00.000Z',
    lastTransitionAt: '2026-12-23T00:00:00.000Z',
    lastNotifiedAt: '2026-12-23T00:00:00.000Z',
    lastNotifyStatus: 'ok',
  };
  await saveQuotaState(stateFile, saved);

  const fileStat = await stat(stateFile);
  assert.equal(fileStat.mode & 0o777, 0o600, 'quota-state.json must have mode 0600');

  const loaded = await loadQuotaState(stateFile);
  assert.deepEqual(loaded, saved);
});

// 5. Notification safety: disabled by default, fixed [PC-DONE] args when enabled, missing cmd warns & continues
await withTempDir(async (dir) => {
  let nowMs = Date.parse('2026-12-23T01:00:00.000Z');
  const calls = [];
  const warnings = [];

  // Default config has notifyEnabled=false
  const defaultCfg = parseQuotaMonitorConfig({}, dir);
  assert.equal(defaultCfg.enabled, true);
  assert.equal(defaultCfg.notifyEnabled, false);
  assert.equal(defaultCfg.stateFile, join(dir, 'quota-state.json'));

  const monitorDisabled = createQuotaMonitor(
    { ...defaultCfg, consecutiveLimit: 1, consecutiveClear: 1, minHoldMs: 0 },
    {
      collectFn: async () => ['利用の上限に達しました'],
      execFileFn: async (cmd, args) => {
        calls.push({ cmd, args });
      },
      warn: (m) => warnings.push(m),
      nowFn: () => nowMs,
    }
  );
  const resDisabled = await monitorDisabled.checkPage({});
  assert.equal(resDisabled.transitioned, true);
  assert.equal(resDisabled.notifyResult.reason, 'notify-disabled');
  assert.equal(calls.length, 0);

  // Enabled config calls execFileFn with fixed [PC-DONE] args
  const stateFileEnabled = join(dir, 'enabled-state.json');
  const enabledCfg = parseQuotaMonitorConfig(
    {
      GEMINI_APPROVER_QUOTA_NOTIFY_ENABLED: 'true',
      GEMINI_APPROVER_QUOTA_NOTIFY_CMD: 'pc-done-notify',
      GEMINI_APPROVER_QUOTA_CONSECUTIVE_LIMIT: '1',
      GEMINI_APPROVER_QUOTA_CONSECUTIVE_CLEAR: '1',
      GEMINI_APPROVER_QUOTA_MIN_HOLD_MS: '0',
      GEMINI_APPROVER_QUOTA_STATE_FILE: stateFileEnabled,
    },
    dir
  );
  const monitorEnabled = createQuotaMonitor(enabledCfg, {
    collectFn: async () => ['You have reached your usage limit'],
    execFileFn: async (cmd, args) => {
      calls.push({ cmd, args });
      return { stdout: '', stderr: '' };
    },
    warn: (m) => warnings.push(m),
    nowFn: () => nowMs,
  });
  const resEnabled = await monitorEnabled.checkPage({});
  assert.equal(resEnabled.transitioned, true);
  assert.equal(resEnabled.notifyResult.sent, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'pc-done-notify');
  assert.ok(calls[0].args.includes('--job-id'));
  assert.ok(calls[0].args.includes('--harness'));
  assert.ok(calls[0].args.includes('--status'));
  assert.ok(calls[0].args.includes('quota_limited'));
  assert.ok(calls[0].args.includes('--summary'));

  const directArgs = buildPcDoneNotifyArgs({ to: 'normal', matchedLabel: '', snippet: '', nowMs });
  assert.ok(directArgs.includes('quota_recovered'));

  // Missing command (ENOENT) warns & continues without throwing
  const stateFileMissing = join(dir, 'missing-cmd-state.json');
  const missingWarnings = [];
  const monitorMissing = createQuotaMonitor(
    {
      ...enabledCfg,
      stateFile: stateFileMissing,
      notifyCmd: 'nonexistent-pc-done-notify',
    },
    {
      collectFn: async () => ['Quota exceeded'],
      execFileFn: async () => {
        const err = new Error('spawn nonexistent-pc-done-notify ENOENT');
        err.code = 'ENOENT';
        throw err;
      },
      warn: (m) => missingWarnings.push(m),
      nowFn: () => nowMs,
    }
  );
  const resMissing = await monitorMissing.checkPage({});
  assert.equal(resMissing.transitioned, true);
  assert.equal(resMissing.notifyResult.sent, false);
  assert.equal(resMissing.notifyResult.reason, 'cmd-not-found');
  assert.equal(missingWarnings.length, 1);
});

// 6. Daemon isolation: processCurrentPage continues approving/processing even if quotaMonitor rejects
await withTempDir(async (dir) => {
  const cfg = parseDaemonConfig(
    {
      GEMINI_APPROVER_MODE: 'notify-only',
      GEMINI_APPROVER_STATE_DIR: dir,
    },
    []
  );
  const mockPage = {
    url: () => 'https://gemini.google.com/app/test-thread',
    title: async () => 'Test Thread',
    evaluate: async () => '新しいチャット',
  };
  let scanned = false;
  const result = await processCurrentPage(
    mockPage,
    cfg,
    { notify: async () => ({ sent: false, reason: 'no-notify-cmd' }) },
    new Map(),
    {
      checkPaused: async () => false,
      scanCards: async () => {
        scanned = true;
        return [];
      },
      quotaMonitor: {
        checkPage: async () => {
          throw new Error('simulated quota monitor failure');
        },
      },
    }
  );
  assert.equal(result.authLost, false);
  assert.equal(result.exitCode, 0);
  assert.equal(scanned, true, 'card scan must still run after quotaMonitor error');
});

console.log('check-quota-monitor: OK');
