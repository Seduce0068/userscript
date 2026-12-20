import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

import {
  buildCardFingerprint,
  extractCodeBlocksText,
  extractNonButtonText,
  scanConfirmationCards,
} from '../src/shared/gemini-approval-core.mjs';
import { appendAuditEntry, redactSecrets } from '../src/daemon/audit.mjs';
import { loadBrowserScannerInitScript } from '../src/daemon/browser-scanner.mjs';
import { createNotifier, NotificationDeduplicator } from '../src/daemon/notifier.mjs';
import {
  classifyApprovalCard,
  detectAuthLost,
  parseDaemonConfig,
  parsePatternList,
} from '../src/daemon/policy.mjs';

class MockElement {
  constructor(tagName, text = '', attrs = {}, style = {}) {
    this.tagName = tagName.toUpperCase();
    this._text = text;
    this.attrs = new Map(Object.entries(attrs));
    this.style = { display: 'block', visibility: 'visible', pointerEvents: 'auto', ...style };
    this.children = [];
    this.parentElement = null;
    this.isConnected = true;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  hasAttribute(name) {
    return this.attrs.has(name);
  }

  getAttribute(name) {
    return this.attrs.has(name) ? String(this.attrs.get(name)) : null;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return `${this._text} ${this.children.map((c) => c.textContent).join(' ')}`;
  }

  matches(selector) {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((part) => {
        if (part === 'button') return this.tagName === 'BUTTON';
        if (part === 'dialog') return this.tagName === 'DIALOG';
        if (part === 'pre') return this.tagName === 'PRE';
        if (part === 'code') return this.tagName === 'CODE';
        const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(part);
        if (attrMatch) return this.getAttribute(attrMatch[1]) === attrMatch[2];
        return false;
      });
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
}

let assertions = 0;
const check = (cond, msg) => {
  assert.ok(cond, msg);
  assertions += 1;
};

// 1. Shared core extracts body text (without pre/code) and code text separately
{
  const root = new MockElement('html');
  const dialog = new MockElement('div', '', { role: 'dialog' });
  dialog.appendChild(new MockElement('p', 'この操作を続行してもよろしいですか？'));
  dialog.appendChild(new MockElement('pre', 'pc-cli status && git status'));
  dialog.appendChild(new MockElement('button', '許可しない'));
  dialog.appendChild(new MockElement('button', '許可する'));
  root.appendChild(dialog);

  const win = { getComputedStyle: (el) => el.style };
  const origHtmlElement = globalThis.HTMLElement;
  globalThis.HTMLElement = MockElement;
  try {
    const matches = scanConfirmationCards(root, win);
    check(matches.length === 1, 'scanConfirmationCards finds task card');
    check(matches[0].kind === 'task', 'Detected card kind is task');
    check(
      matches[0].bodyText.includes('この操作を続行してもよろしいですか') &&
        !matches[0].bodyText.includes('pc-cli status'),
      'extractNonButtonText excludes pre/code blocks from bodyText'
    );
    check(matches[0].codeText === 'pc-cli status && git status', 'extractCodeBlocksText captures pre/code content');
    const fp2 = buildCardFingerprint('task', matches[0].bodyText, matches[0].codeText, matches[0].allowLabel);
    check(matches[0].fingerprint === fp2, 'buildCardFingerprint is deterministic');
    check(extractNonButtonText(dialog, dialog.querySelectorAll('button')).length > 0, 'extractNonButtonText works directly');
    check(extractCodeBlocksText(dialog) === 'pc-cli status && git status', 'extractCodeBlocksText works directly');
  } finally {
    globalThis.HTMLElement = origHtmlElement;
  }
}

// 2. Policy classifier is strictly Fail-Closed by default (dry-run / notify-only)
{
  const defaultCfg = parseDaemonConfig({}, []);
  check(defaultCfg.mode === 'notify-only', 'Default mode is notify-only');
  check(defaultCfg.allowPatterns.length === 0, 'Default allowPatterns is empty');

  const card = {
    kind: 'task',
    bodyText: 'この操作を続行してもよろしいですか？',
    codeText: 'pc-cli status',
  };

  const d1 = classifyApprovalCard(card, { ...defaultCfg, allowPatterns: [/pc-cli status/i] });
  check(d1.action === 'notify-only' && d1.reason === 'dry-run-mode', 'Dry-run mode never auto-approves');

  const autoCfgEmpty = parseDaemonConfig({ GEMINI_APPROVER_MODE: 'auto-allow' }, []);
  const d2 = classifyApprovalCard(card, autoCfgEmpty);
  check(
    d2.action === 'notify-only' && d2.reason === 'empty-allowlist-fail-closed',
    'auto-allow with empty allowlist fails closed to notify-only'
  );

  const dryOverride = parseDaemonConfig({ GEMINI_APPROVER_MODE: 'auto-allow' }, ['--dry-run']);
  check(dryOverride.mode === 'notify-only', '--dry-run CLI flag overrides GEMINI_APPROVER_MODE=auto-allow');
}

// 3. Policy classifier auto-allows only explicit allowlist matches and blocks deny/pause/oversize/disallowed kind
{
  const cfg = parseDaemonConfig(
    {
      GEMINI_APPROVER_MODE: 'auto-allow',
      GEMINI_APPROVER_ALLOW_KINDS: 'task',
      GEMINI_APPROVER_ALLOW_PATTERNS: JSON.stringify(['^この操作を続行してもよろしいですか.*\\npc-cli status$']),
      GEMINI_APPROVER_MAX_CODE_LENGTH: '120',
    },
    []
  );

  const safeCard = {
    kind: 'task',
    bodyText: 'この操作を続行してもよろしいですか？',
    codeText: 'pc-cli status',
  };
  const ok = classifyApprovalCard(safeCard, cfg, { paused: false });
  check(ok.action === 'auto-allow' && ok.reason === 'matched-allow-pattern', 'Safe allowlisted card is auto-allowed');

  const paused = classifyApprovalCard(safeCard, cfg, { paused: true });
  check(paused.action === 'notify-only' && paused.reason === 'paused-kill-switch', 'PAUSE kill-switch forces notify-only');

  const mcpCard = {
    kind: 'mcp',
    bodyText: 'この操作を続行してもよろしいですか？',
    codeText: 'pc-cli status',
  };
  const disallowedKind = classifyApprovalCard(mcpCard, cfg);
  check(disallowedKind.action === 'notify-only' && disallowedKind.reason === 'kind-not-allowed', 'Disallowed kind falls back to notify-only');

  const dangerousCard = {
    kind: 'task',
    bodyText: 'この操作を続行してもよろしいですか？',
    codeText: 'pc-cli status && rm -rf /tmp/foo',
  };
  const cfgLooseAllow = { ...cfg, allowPatterns: [/pc-cli status/i] };
  const denied = classifyApprovalCard(dangerousCard, cfgLooseAllow);
  check(denied.action === 'notify-only' && denied.reason === 'matched-deny-pattern', 'Deny pattern overrides allowlist');

  const jpSendCard = {
    kind: 'task',
    bodyText: 'メールを送信してもよろしいですか？',
    codeText: 'pc-cli status',
  };
  const jpDenied = classifyApprovalCard(jpSendCard, cfgLooseAllow);
  check(jpDenied.action === 'notify-only' && jpDenied.reason === 'matched-deny-pattern', 'Japanese external send keyword overrides allowlist');

  const oversizedCard = {
    kind: 'task',
    bodyText: 'この操作を続行してもよろしいですか？',
    codeText: 'a'.repeat(200),
  };
  const tooLarge = classifyApprovalCard(oversizedCard, cfgLooseAllow);
  check(tooLarge.action === 'notify-only' && tooLarge.reason === 'code-too-large', 'Oversized code block falls back to notify-only');
}

// 4. Config parser clamps intervals/sweep limits and parses newline patterns
{
  const cfg = parseDaemonConfig(
    {
      GEMINI_APPROVER_POLL_INTERVAL_MS: '100',
      GEMINI_APPROVER_SWEEP_LIMIT: '99',
      GEMINI_APPROVER_ALLOW_PATTERNS: '# comment\npc-cli status\n\ngit status\n',
    },
    []
  );
  check(cfg.pollIntervalMs === 3000, 'Poll interval is clamped to minimum 3000ms');
  check(cfg.sweepLimit === 10, 'Sweep limit is clamped to maximum 10');
  check(cfg.allowPatterns.length === 2, 'Newline pattern parser skips comments and blank lines');
  check(parsePatternList('').length === 0, 'Empty pattern string returns empty array');
}

// 5. Auth-loss detector
{
  check(
    detectAuthLost('https://accounts.google.com/v3/signin/identifier').authLost === true,
    'Detects redirect to accounts.google.com'
  );
  check(
    detectAuthLost('https://gemini.google.com/app/abc123', '新しいチャット').authLost === false,
    'Does not flag active Gemini session as auth-lost'
  );
  check(
    detectAuthLost('https://gemini.google.com/app', 'アカウントを選択してログイン').authLost === true,
    'Detects Japanese account chooser sign-in prompt'
  );
}

// 6. Audit logger redacts secrets and creates 0600 JSONL file
{
  const sample = 'Bearer eyJhbGciOiJ.secret12345 ghp_1234567890abcdef1234567890 token=supersecret AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz';
  const redacted = redactSecrets(sample);
  check(!redacted.includes('secret12345'), 'Redacts Bearer tokens');
  check(!redacted.includes('ghp_1234567890'), 'Redacts GitHub tokens');
  check(!redacted.includes('supersecret'), 'Redacts token= values');
  check(!redacted.includes('AIzaSyAbCdEf'), 'Redacts Google API keys');

  const dir = await mkdtemp(join(tmpdir(), 'gemini-approver-test-'));
  try {
    const logPath = join(dir, 'audit.jsonl');
    await appendAuditEntry(logPath, { event: 'notify-only', excerpt: sample });
    const raw = await readFile(logPath, 'utf8');
    const parsed = JSON.parse(raw.trim());
    check(parsed.event === 'notify-only', 'Writes valid JSONL record');
    check(!parsed.excerpt.includes('supersecret'), 'Audit log redacts excerpt secrets');
    const st = await stat(logPath);
    check((st.mode & 0o777) === 0o600, 'Audit log file has 0600 permissions');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// 7. Notifier deduplicates by TTL and passes payload via env/stdin without command interpolation
{
  const dedup = new NotificationDeduplicator(1000);
  check(dedup.shouldNotify('k1', 100) === true, 'First notification is allowed');
  check(dedup.shouldNotify('k1', 500) === false, 'Duplicate notification within TTL is suppressed');
  check(dedup.shouldNotify('k1', 1200) === true, 'Notification after TTL expiry is allowed again');

  const calls = [];
  const notifier = createNotifier({
    notifyCmd: 'my-notify-bin --stdin',
    ttlMs: 60000,
    execFn: async (cmd, opts) => {
      calls.push({ cmd, opts });
      return { stdout: '', stderr: '' };
    },
  });

  const r1 = await notifier.notify(
    {
      event: 'approval-pending',
      fingerprint: 'task-deadbeef',
      title: 'Gemini 承認待ち',
      body: '$(touch /tmp/pwned) Bearer secretTokenValue12345',
      url: 'https://gemini.google.com/app/test',
    },
    1000
  );
  check(r1.sent === true, 'Notifier sends first notification');
  check(calls.length === 1, 'execFn invoked once');
  check(calls[0].cmd === 'my-notify-bin --stdin', 'Command string is never interpolated with DOM text');
  check(!calls[0].opts.env.GEMINI_NOTIFY_BODY.includes('secretTokenValue12345'), 'Notifier redacts secrets in env body');
  check(calls[0].opts.stdinText.includes('task-deadbeef'), 'Notifier passes JSON payload on stdin');

  const r2 = await notifier.notify(
    {
      event: 'approval-pending',
      fingerprint: 'task-deadbeef',
      title: 'Gemini 承認待ち',
      body: 'duplicate',
    },
    2000
  );
  check(r2.sent === false && r2.reason === 'deduplicated', 'Notifier suppresses duplicate fingerprint');

  const silentNotifier = createNotifier({ notifyCmd: '' });
  const r3 = await silentNotifier.notify({ fingerprint: 'task-1', body: 'test' }, 1000);
  check(r3.sent === false && r3.reason === 'no-notify-cmd', 'Notifier handles unset notifyCmd cleanly');
}

// 8. Browser init script executes cleanly in VM and exposes __geminiApprovalCore
{
  const initScript = await loadBrowserScannerInitScript();
  const sandbox = {
    HTMLElement: MockElement,
    Set,
    Array,
    Math,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(initScript, sandbox);
  check(
    typeof sandbox.__geminiApprovalCore?.scanConfirmationCards === 'function',
    'Browser init script exposes globalThis.__geminiApprovalCore.scanConfirmationCards'
  );
}

console.log(`PASS: check-gemini-approver-daemon (${assertions} assertions)`);
