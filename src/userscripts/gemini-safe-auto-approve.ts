import {
  SETTLE_DELAY_MS,
  findConfirmationCard,
  getButtonCardKind,
  isClickableButton,
} from '../shared/gemini-approval-core.mjs';

(function () {
  'use strict';

  const DEBUG = false;

  const logDebug = (...args: unknown[]): void => {
    if (DEBUG) {
      console.info('[gemini-safe-auto-approve]', ...args);
    }
  };

  const handledButtons = new WeakSet<Element>();
  const pendingButtons = new WeakSet<Element>();

  const scan = (): void => {
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (handledButtons.has(btn) || pendingButtons.has(btn)) continue;
      const kind = getButtonCardKind(btn);
      if (!kind) continue;
      if (!isClickableButton(btn, window)) continue;

      const card = findConfirmationCard(btn, kind, window);
      if (!card) continue;

      pendingButtons.add(btn);
      window.setTimeout(() => {
        pendingButtons.delete(btn);
        if (handledButtons.has(btn) || !btn.isConnected || !isClickableButton(btn, window)) return;
        // 500ms 待機後のクリック直前にもカード境界とペアを再検証する
        if (!findConfirmationCard(btn, kind, window)) return;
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
