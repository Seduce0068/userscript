// ==UserScript==
// @name         Gemini: auto-approve task confirmation cards
// @namespace    https://github.com/Seduce0068
// @version      0.2.0
// @description  Gemini Task の実行確認カード（「この操作を続行してもよろしいですか？」/「許可する」）を自動押下する（誤爆防止のため確認カード構造のみ対象）。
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
  const ALLOW_LABEL = /^(許可する|allow|approve|continue)$/i;
  const DENY_LABEL = /^(許可しない|deny|reject|cancel|don't allow)$/i;
  const SETTLE_DELAY_MS = 500;
  const CONFIRMATION_MARKERS = [
    "\u3053\u306E\u64CD\u4F5C\u3092\u7D9A\u884C\u3057\u3066\u3082\u3088\u308D\u3057\u3044\u3067\u3059\u304B",
    "potentially unsafe",
    "\u30B3\u30DE\u30F3\u30C9\u5B9F\u884C",
    "\u30EA\u30B9\u30AF\u3092\u78BA\u8A8D",
    "run command",
    "execute_bash"
  ];
  const norm = (value) => (value || "").replace(/\s+/g, " ").trim();
  const isConfirmationCardText = (text) => {
    const lower = text.toLowerCase();
    return CONFIRMATION_MARKERS.some((marker) => lower.includes(marker.toLowerCase()));
  };
  const isClickableButton = (btn) => {
    if (!(btn instanceof HTMLElement)) return false;
    if (btn.hasAttribute("disabled") || btn.getAttribute("aria-disabled") === "true") {
      return false;
    }
    const style = window.getComputedStyle(btn);
    return style.display !== "none" && style.visibility !== "hidden" && style.pointerEvents !== "none";
  };
  const handledButtons = /* @__PURE__ */ new WeakSet();
  const pendingButtons = /* @__PURE__ */ new WeakSet();
  const findConfirmationCard = (allowBtn) => {
    let cur = allowBtn.parentElement;
    for (let i = 0; cur && i < 8; i += 1, cur = cur.parentElement) {
      const buttons = Array.from(cur.querySelectorAll('button, [role="button"]'));
      const hasDeny = buttons.some((b) => b !== allowBtn && DENY_LABEL.test(norm(b.textContent)));
      if (hasDeny && isConfirmationCardText(cur.textContent || "")) {
        return cur;
      }
    }
    return null;
  };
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
        handledButtons.add(btn);
        console.info("[gemini-safe-auto-approve] Auto-approving Gemini confirmation card");
        btn.click();
      }, SETTLE_DELAY_MS);
    }
  };
  const g = globalThis;
  if (typeof g.__GEMINI_SAFE_AUTO_APPROVE_TEST__ === "boolean" && g.__GEMINI_SAFE_AUTO_APPROVE_TEST__) {
    g.__geminiSafeAutoApprove = { isConfirmationCardText, ALLOW_LABEL, DENY_LABEL, norm };
    return;
  }
  let timer = null;
  const scheduleScan = () => {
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
