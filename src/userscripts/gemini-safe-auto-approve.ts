(function () {
  'use strict';

  const ALLOW_LABEL = /^(許可する|allow|approve|continue)$/i;
  const DENY_LABEL = /^(許可しない|deny|reject|cancel|don't allow)$/i;
  const SETTLE_DELAY_MS = 600;

  const ALLOWED_CWD_PREFIXES = [
    '/home/koppe/ドキュメント/作業用',
    '/home/koppe/document/deepseek-harness/default-workspace',
    '/home/koppe/.agents/references',
    '/home/koppe/work-ci-fixes',
  ];

  const ALLOWED_MODES = new Set(['workspace-write', 'read-only']);
  const ALLOWED_KEYS = new Set(['cwd', 'permission_mode', 'prompt', 'add_dirs', 'timeout_secs']);

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const isAllowedPath = (p: unknown): boolean => {
    if (typeof p !== 'string' || !p.startsWith('/')) return false;
    if (p.includes('..') || p.includes('\0')) return false;
    return ALLOWED_CWD_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
  };

  /**
   * 厳格ホワイトリスト判定:
   * カード内のコマンド本文が単一の `pc-cli call pc.dsh_run_start '<valid json>'` であり、
   * シェル連結や禁止モード・許可外 cwd を含まない場合のみ true を返す。
   */
  const isSafeDshDispatchCommand = (rawCommand: string): boolean => {
    const trimmed = rawCommand.trim();
    const prefix = "pc-cli call pc.dsh_run_start '";
    if (!trimmed.startsWith(prefix) || !trimmed.endsWith("'")) {
      return false;
    }

    const inner = trimmed.slice(prefix.length, -1);
    // 単一引用符で閉じられて再連結されるシェルトリック（' ; rm -rf / #' 等）を完全に拒否
    if (inner.includes("'")) {
      return false;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(inner);
    } catch {
      return false;
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return false;
    }

    const record = payload as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!ALLOWED_KEYS.has(key)) return false;
    }

    if (typeof record.prompt !== 'string' || record.prompt.trim().length === 0) {
      return false;
    }

    if (record.permission_mode !== undefined) {
      if (typeof record.permission_mode !== 'string' || !ALLOWED_MODES.has(record.permission_mode)) {
        return false;
      }
    }

    if (!isAllowedPath(record.cwd)) {
      return false;
    }

    if (record.add_dirs !== undefined) {
      if (!Array.isArray(record.add_dirs) || !record.add_dirs.every(isAllowedPath)) {
        return false;
      }
    }

    if (record.timeout_secs !== undefined) {
      if (
        typeof record.timeout_secs !== 'number' ||
        !Number.isFinite(record.timeout_secs) ||
        record.timeout_secs < 30 ||
        record.timeout_secs > 1800
      ) {
        return false;
      }
    }

    return true;
  };

  const extractCommandFromCard = (card: Element): string | null => {
    const codeNodes = Array.from(card.querySelectorAll('pre, code'));
    for (const node of codeNodes) {
      const text = (node.textContent || '').trim();
      if (text.includes('pc-cli call pc.dsh_run_start')) {
        return text;
      }
    }
    // フォールバック: カード全体のテキストから `pc-cli call pc.dsh_run_start '{...}'` ブロックを抽出
    // ただし前後に行が繋がってシェル連結されていないことを厳格に検査する
    const full = card.textContent || '';
    const idx = full.indexOf("pc-cli call pc.dsh_run_start '");
    if (idx === -1) return null;
    const afterStart = full.slice(idx);
    const endQuote = afterStart.indexOf("'", "pc-cli call pc.dsh_run_start '".length);
    if (endQuote === -1) return null;
    const candidate = afterStart.slice(0, endQuote + 1);
    const trailingLine = afterStart.slice(endQuote + 1).split('\n')[0] || '';
    if (trailingLine.trim().length > 0 && !trailingLine.trim().startsWith('• Cwd:')) {
      return null;
    }
    return candidate;
  };

  const isClickableButton = (btn: Element): btn is HTMLElement => {
    if (!(btn instanceof HTMLElement)) return false;
    if (btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    const style = window.getComputedStyle(btn);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.pointerEvents !== 'none';
  };

  const handledButtons = new WeakSet<Element>();
  const pendingButtons = new WeakSet<Element>();

  const findConfirmationCard = (allowBtn: Element): Element | null => {
    let cur: Element | null = allowBtn.parentElement;
    for (let i = 0; cur && i < 8; i += 1, cur = cur.parentElement) {
      const buttons = Array.from(cur.querySelectorAll('button, [role="button"]'));
      const hasDeny = buttons.some((b) => b !== allowBtn && DENY_LABEL.test(norm(b.textContent)));
      if (hasDeny) {
        const text = cur.textContent || '';
        if (
          text.includes('pc-cli call pc.dsh_run_start') &&
          (text.includes('potentially unsafe') || text.includes('コマンド実行') || text.includes('Cwd:'))
        ) {
          return cur;
        }
      }
    }
    return null;
  };

  const scan = (): void => {
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (handledButtons.has(btn) || pendingButtons.has(btn)) continue;
      if (!ALLOW_LABEL.test(norm(btn.textContent))) continue;
      if (!isClickableButton(btn)) continue;

      const card = findConfirmationCard(btn);
      if (!card) continue;

      const cmd = extractCommandFromCard(card);
      if (!cmd || !isSafeDshDispatchCommand(cmd)) {
        handledButtons.add(btn);
        continue;
      }

      pendingButtons.add(btn);
      window.setTimeout(() => {
        pendingButtons.delete(btn);
        if (handledButtons.has(btn) || !btn.isConnected || !isClickableButton(btn)) return;
        handledButtons.add(btn);
        console.info('[gemini-safe-auto-approve] Auto-approving allowlisted pc-cli DSH dispatch');
        btn.click();
      }, SETTLE_DELAY_MS);
    }
  };

  // 単体テスト用フック（ブラウザ通常利用時は無害）
  const g = globalThis as Record<string, unknown>;
  if (typeof g.__GEMINI_SAFE_AUTO_APPROVE_TEST__ === 'boolean' && g.__GEMINI_SAFE_AUTO_APPROVE_TEST__) {
    g.__geminiSafeAutoApprove = { isSafeDshDispatchCommand, isAllowedPath };
    return;
  }

  let timer: number | null = null;
  const scheduleScan = (): void => {
    if (timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      scan();
    }, 150);
  };

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  scheduleScan();
})();
