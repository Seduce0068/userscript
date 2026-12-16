(function () {
  'use strict';

  const ALLOW_LABEL = /^(許可する|allow|approve|continue)$/i;
  const DENY_LABEL = /^(許可しない|deny|reject|cancel|don't allow)$/i;
  const SETTLE_DELAY_MS = 500;

  const CONFIRMATION_MARKERS = [
    'この操作を続行してもよろしいですか',
    'potentially unsafe',
    'コマンド実行',
    'リスクを確認',
    'run command',
    'execute_bash',
  ];

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const isConfirmationCardText = (text: string): boolean => {
    const lower = text.toLowerCase();
    return CONFIRMATION_MARKERS.some((marker) => lower.includes(marker.toLowerCase()));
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

  /**
   * 通常の送信ボタンやチャット内UIを誤押下しないよう、
   * 同一カード内に「許可しない」等のペアボタンがあり、かつ確認カード文言を含む場合のみ対象とする。
   */
  const findConfirmationCard = (allowBtn: Element): Element | null => {
    let cur: Element | null = allowBtn.parentElement;
    for (let i = 0; cur && i < 8; i += 1, cur = cur.parentElement) {
      const buttons = Array.from(cur.querySelectorAll('button, [role="button"]'));
      const hasDeny = buttons.some((b) => b !== allowBtn && DENY_LABEL.test(norm(b.textContent)));
      if (hasDeny && isConfirmationCardText(cur.textContent || '')) {
        return cur;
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

      pendingButtons.add(btn);
      window.setTimeout(() => {
        pendingButtons.delete(btn);
        if (handledButtons.has(btn) || !btn.isConnected || !isClickableButton(btn)) return;
        handledButtons.add(btn);
        console.info('[gemini-safe-auto-approve] Auto-approving Gemini confirmation card');
        btn.click();
      }, SETTLE_DELAY_MS);
    }
  };

  // 単体テスト用フック（ブラウザ通常利用時は無害）
  const g = globalThis as Record<string, unknown>;
  if (typeof g.__GEMINI_SAFE_AUTO_APPROVE_TEST__ === 'boolean' && g.__GEMINI_SAFE_AUTO_APPROVE_TEST__) {
    g.__geminiSafeAutoApprove = { isConfirmationCardText, ALLOW_LABEL, DENY_LABEL, norm };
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
