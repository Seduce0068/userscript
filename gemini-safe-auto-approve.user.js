// ==UserScript==
// @name         Gemini: auto-approve task confirmation cards
// @namespace    https://github.com/Seduce0068
// @version      0.2.2
// @description  Gemini Task の確認ダイアログ／確認カード（許可・拒否ボタンペア＋確認文言を含む限定境界）を自動押下する。コマンド内容の個別フィルタは行わない。
// @author       Seduce0068 + gemini
// @match        https://gemini.google.com/*
// @grant        none
// @run-at       document-idle
// @noframes
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/gemini-safe-auto-approve.user.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/gemini-safe-auto-approve.user.js
// ==/UserScript==

(function() {
  "use strict";
  const DEBUG = false;
  const ALLOW_LABEL = /^(許可する|allow|approve|continue)$/i;
  const DENY_LABEL = /^(許可しない|deny|reject|cancel|don't allow)$/i;
  const SETTLE_DELAY_MS = 500;
  const MAX_ANCESTOR_DEPTH = 4;
  const MAX_CARD_BUTTONS = 8;
  const MAX_CARD_TEXT_LENGTH = 2e3;
  const CONFIRMATION_MARKERS = [
    "\u3053\u306E\u64CD\u4F5C\u3092\u7D9A\u884C\u3057\u3066\u3082\u3088\u308D\u3057\u3044\u3067\u3059\u304B",
    "potentially unsafe",
    "\u30EA\u30B9\u30AF\u3092\u78BA\u8A8D"
  ];
  const logDebug = (...args) => {
    if (DEBUG) {
      console.info("[gemini-safe-auto-approve]", ...args);
    }
  };
  const norm = (value) => (value || "").replace(/\s+/g, " ").trim();
  const isConfirmationCardText = (text) => {
    const normalized = norm(text);
    if (!normalized || normalized.length > MAX_CARD_TEXT_LENGTH) return false;
    const lower = normalized.toLowerCase();
    return CONFIRMATION_MARKERS.some((marker) => lower.includes(marker.toLowerCase()));
  };
  const isElementVisible = (el) => {
    let cur = el;
    while (cur) {
      if (cur.hasAttribute("hidden") || cur.hasAttribute("inert")) return false;
      if (cur.getAttribute("aria-hidden") === "true") return false;
      const style = window.getComputedStyle(cur);
      if (style.display === "none" || style.visibility === "hidden") return false;
      if (cur === el && style.pointerEvents === "none") return false;
      cur = cur.parentElement;
    }
    return true;
  };
  const isClickableButton = (btn) => {
    if (!(btn instanceof HTMLElement)) return false;
    if (btn.hasAttribute("disabled") || btn.getAttribute("aria-disabled") === "true") {
      return false;
    }
    return isElementVisible(btn);
  };
  const extractNonButtonText = (card, buttons) => {
    if (typeof card.cloneNode === "function") {
      const clone = card.cloneNode(true);
      for (const el of Array.from(clone.querySelectorAll('button, [role="button"], pre, code'))) {
        el.remove();
      }
      return norm(clone.textContent);
    }
    const excluded = /* @__PURE__ */ new Set();
    for (const b of buttons) {
      const label = norm(b.textContent);
      if (label) excluded.add(label);
    }
    for (const codeEl of Array.from(card.querySelectorAll("pre, code"))) {
      const codeText = norm(codeEl.textContent);
      if (codeText) excluded.add(codeText);
    }
    let stripped = norm(card.textContent);
    if (!stripped) return "";
    for (const item of excluded) {
      stripped = stripped.split(item).join(" ");
    }
    return norm(stripped);
  };
  const isValidConfirmationContainer = (container, allowBtn) => {
    if (!isElementVisible(container)) return false;
    const buttons = Array.from(container.querySelectorAll('button, [role="button"]'));
    if (buttons.length < 2 || buttons.length > MAX_CARD_BUTTONS) return false;
    const hasDeny = buttons.some(
      (b) => b !== allowBtn && isClickableButton(b) && DENY_LABEL.test(norm(b.textContent))
    );
    if (!hasDeny) return false;
    const bodyText = extractNonButtonText(container, buttons);
    return isConfirmationCardText(bodyText);
  };
  const findConfirmationCard = (allowBtn) => {
    const dialog = allowBtn.closest('[role="dialog"], [role="alertdialog"], dialog');
    if (dialog) {
      return isValidConfirmationContainer(dialog, allowBtn) ? dialog : null;
    }
    let cur = allowBtn.parentElement;
    for (let i = 0; cur && i < MAX_ANCESTOR_DEPTH; i += 1, cur = cur.parentElement) {
      if (isValidConfirmationContainer(cur, allowBtn)) {
        return cur;
      }
    }
    return null;
  };
  const handledButtons = /* @__PURE__ */ new WeakSet();
  const pendingButtons = /* @__PURE__ */ new WeakSet();
  const scan = () => {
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
        if (!findConfirmationCard(btn)) return;
        handledButtons.add(btn);
        logDebug("Auto-approving Gemini confirmation card");
        btn.click();
      }, SETTLE_DELAY_MS);
    }
  };
  let timer = null;
  const scheduleScan = () => {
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
    attributeFilter: ["disabled", "aria-disabled", "hidden", "aria-hidden", "inert", "style", "class"]
  });
  scheduleScan();
})();
