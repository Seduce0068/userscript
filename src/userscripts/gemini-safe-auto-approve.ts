(function () {
  'use strict';

  const DEBUG = false;
  const ALLOW_LABEL = /^(許可する|allow|approve|continue)$/i;
  const MCP_ALLOW_LABEL = /^(常に許可|always allow)$/i;
  const DENY_LABEL = /^(許可しない|deny|reject|cancel|don't allow)$/i;
  const SETTLE_DELAY_MS = 500;
  const MAX_ANCESTOR_DEPTH = 4;
  const MAX_CARD_BUTTONS = 8;
  const MAX_CARD_TEXT_LENGTH = 2000;

  const CONFIRMATION_MARKERS = [
    'この操作を続行してもよろしいですか',
    'potentially unsafe',
    'リスクを確認',
  ];

  const MCP_CONFIRMATION_MARKERS = [
    'の使用を許可しますか',
    'このアプリでの操作を許可し',
    '次回以降は確認しないようにします',
    'let gemini use',
    'without asking again',
  ];

  type CardKind = 'task' | 'mcp';

  const logDebug = (...args: unknown[]): void => {
    if (DEBUG) {
      console.info('[gemini-safe-auto-approve]', ...args);
    }
  };

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const isConfirmationCardText = (text: string, kind: CardKind): boolean => {
    const normalized = norm(text);
    if (!normalized || normalized.length > MAX_CARD_TEXT_LENGTH) return false;
    const lower = normalized.toLowerCase();
    const markers = kind === 'mcp' ? MCP_CONFIRMATION_MARKERS : CONFIRMATION_MARKERS;
    return markers.some((marker) => lower.includes(marker.toLowerCase()));
  };

  const getButtonCardKind = (btn: Element): CardKind | null => {
    const label = norm(btn.textContent);
    if (ALLOW_LABEL.test(label)) return 'task';
    if (MCP_ALLOW_LABEL.test(label)) return 'mcp';
    return null;
  };

  const isElementVisible = (el: Element): boolean => {
    let cur: Element | null = el;
    while (cur) {
      if (cur.hasAttribute('hidden') || cur.hasAttribute('inert')) return false;
      if (cur.getAttribute('aria-hidden') === 'true') return false;
      const style = window.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (cur === el && style.pointerEvents === 'none') return false;
      cur = cur.parentElement;
    }
    return true;
  };

  const isClickableButton = (btn: Element): btn is HTMLElement => {
    if (!(btn instanceof HTMLElement)) return false;
    if (btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    return isElementVisible(btn);
  };

  /**
   * ボタン文言とコードブロック（pre/code）を除いたカード本文を返す。
   * 長大なスクリプト本文で MAX_CARD_TEXT_LENGTH を超過する誤拒否や、
   * スクリプト内の文字列による誤一致を防ぐ。
   */
  const extractNonButtonText = (card: Element, buttons: Element[]): string => {
    if (typeof card.cloneNode === 'function') {
      const clone = card.cloneNode(true) as Element;
      for (const el of Array.from(clone.querySelectorAll('button, [role="button"], pre, code'))) {
        el.remove();
      }
      return norm(clone.textContent);
    }

    const excluded = new Set<string>();
    for (const b of buttons) {
      const label = norm(b.textContent);
      if (label) excluded.add(label);
    }
    for (const codeEl of Array.from(card.querySelectorAll('pre, code'))) {
      const codeText = norm(codeEl.textContent);
      if (codeText) excluded.add(codeText);
    }
    let stripped = norm(card.textContent);
    if (!stripped) return '';
    for (const item of excluded) {
      stripped = stripped.split(item).join(' ');
    }
    return norm(stripped);
  };

  const isValidConfirmationContainer = (
    container: Element,
    allowBtn: Element,
    kind: CardKind
  ): boolean => {
    if (!isElementVisible(container)) return false;
    const buttons = Array.from(container.querySelectorAll('button, [role="button"]'));
    if (buttons.length < 2 || buttons.length > MAX_CARD_BUTTONS) return false;
    const hasDeny = buttons.some(
      (b) => b !== allowBtn && isClickableButton(b) && DENY_LABEL.test(norm(b.textContent))
    );
    if (!hasDeny) return false;
    const bodyText = extractNonButtonText(container, buttons);
    return isConfirmationCardText(bodyText, kind);
  };

  /**
   * 誤爆防止のため、まず role="dialog" / role="alertdialog" / dialog 境界を確認し、
   * なければ allowBtn の直近祖先（最大 4 階層、ボタン数・文字数上限あり）から
   * 許可/拒否ボタンペアと確認文言（ボタン文字・コードブロック除外後）が一致する最小共通祖先のみを対象とする。
   */
  const findConfirmationCard = (allowBtn: Element, kind: CardKind): Element | null => {
    const dialog = allowBtn.closest('[role="dialog"], [role="alertdialog"], dialog');
    if (dialog) {
      return isValidConfirmationContainer(dialog, allowBtn, kind) ? dialog : null;
    }

    let cur: Element | null = allowBtn.parentElement;
    for (let i = 0; cur && i < MAX_ANCESTOR_DEPTH; i += 1, cur = cur.parentElement) {
      if (isValidConfirmationContainer(cur, allowBtn, kind)) {
        return cur;
      }
    }
    return null;
  };

  const handledButtons = new WeakSet<Element>();
  const pendingButtons = new WeakSet<Element>();

  const scan = (): void => {
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (handledButtons.has(btn) || pendingButtons.has(btn)) continue;
      const kind = getButtonCardKind(btn);
      if (!kind) continue;
      if (!isClickableButton(btn)) continue;

      const card = findConfirmationCard(btn, kind);
      if (!card) continue;

      pendingButtons.add(btn);
      window.setTimeout(() => {
        pendingButtons.delete(btn);
        if (handledButtons.has(btn) || !btn.isConnected || !isClickableButton(btn)) return;
        // 500ms 待機後のクリック直前にもカード境界とペアを再検証する
        if (!findConfirmationCard(btn, kind)) return;
        handledButtons.add(btn);
        logDebug(`Auto-approving Gemini ${kind} confirmation card`);
        btn.click();
      }, SETTLE_DELAY_MS);
    }
  };

  let timer: number | null = null;
  const scheduleScan = (): void => {
    if (timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      scan();
    }, 150);
  };

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'aria-disabled', 'hidden', 'aria-hidden', 'inert', 'style', 'class'],
  });
  scheduleScan();
})();
