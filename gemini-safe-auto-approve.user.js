// ==UserScript==
// @name         Gemini: auto-approve task confirmation cards
// @namespace    https://github.com/Seduce0068
// @version      0.3.0
// @description  Gemini Task の確認ダイアログ／確認カードおよび MCP アプリ許可カード（許可・拒否ボタンペア＋確認文言を含む限定境界）を自動押下する。コマンド内容の個別フィルタは行わない。
// @author       Seduce0068 + gemini
// @match        https://gemini.google.com/*
// @grant        none
// @run-at       document-idle
// @noframes
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/gemini-safe-auto-approve.user.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/gemini-safe-auto-approve.user.js
// ==/UserScript==

(() => {
  // src/shared/gemini-approval-core.mjs
  var ALLOW_LABEL = /^(許可する|allow|approve|continue)$/i;
  var MCP_ALLOW_LABEL = /^(常に許可|always allow)$/i;
  var DENY_LABEL = /^(許可しない|deny|reject|cancel|don't allow)$/i;
  var SETTLE_DELAY_MS = 500;
  var MAX_ANCESTOR_DEPTH = 4;
  var MAX_CARD_BUTTONS = 8;
  var MAX_CARD_TEXT_LENGTH = 2e3;
  var CONFIRMATION_MARKERS = [
    "\u3053\u306E\u64CD\u4F5C\u3092\u7D9A\u884C\u3057\u3066\u3082\u3088\u308D\u3057\u3044\u3067\u3059\u304B",
    "potentially unsafe",
    "\u30EA\u30B9\u30AF\u3092\u78BA\u8A8D"
  ];
  var MCP_CONFIRMATION_MARKERS = [
    "\u306E\u4F7F\u7528\u3092\u8A31\u53EF\u3057\u307E\u3059\u304B",
    "\u3053\u306E\u30A2\u30D7\u30EA\u3067\u306E\u64CD\u4F5C\u3092\u8A31\u53EF\u3057",
    "\u6B21\u56DE\u4EE5\u964D\u306F\u78BA\u8A8D\u3057\u306A\u3044\u3088\u3046\u306B\u3057\u307E\u3059",
    "let gemini use",
    "without asking again"
  ];
  var norm = (value) => (value || "").replace(/\s+/g, " ").trim();
  var isConfirmationCardText = (text, kind) => {
    const normalized = norm(text);
    if (!normalized || normalized.length > MAX_CARD_TEXT_LENGTH) return false;
    const lower = normalized.toLowerCase();
    const markers = kind === "mcp" ? MCP_CONFIRMATION_MARKERS : CONFIRMATION_MARKERS;
    return markers.some((marker) => lower.includes(marker.toLowerCase()));
  };
  var getButtonCardKind = (btn) => {
    const label = norm(btn?.textContent);
    if (ALLOW_LABEL.test(label)) return "task";
    if (MCP_ALLOW_LABEL.test(label)) return "mcp";
    return null;
  };
  var isElementVisible = (el, win = typeof window !== "undefined" ? window : null) => {
    let cur = el;
    while (cur) {
      if (cur.hasAttribute("hidden") || cur.hasAttribute("inert")) return false;
      if (cur.getAttribute("aria-hidden") === "true") return false;
      if (win && typeof win.getComputedStyle === "function") {
        const style = win.getComputedStyle(cur);
        if (style.display === "none" || style.visibility === "hidden") return false;
        if (cur === el && style.pointerEvents === "none") return false;
      }
      cur = cur.parentElement;
    }
    return true;
  };
  var isClickableButton = (btn, win = typeof window !== "undefined" ? window : null) => {
    if (typeof HTMLElement !== "undefined" && !(btn instanceof HTMLElement)) return false;
    if (!btn || typeof btn.hasAttribute !== "function") return false;
    if (btn.hasAttribute("disabled") || btn.getAttribute("aria-disabled") === "true") {
      return false;
    }
    return isElementVisible(btn, win);
  };
  var extractNonButtonText = (card, buttons) => {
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
  var isValidConfirmationContainer = (container, allowBtn, kind, win = typeof window !== "undefined" ? window : null) => {
    if (!isElementVisible(container, win)) return false;
    const buttons = Array.from(container.querySelectorAll('button, [role="button"]'));
    if (buttons.length < 2 || buttons.length > MAX_CARD_BUTTONS) return false;
    const hasDeny = buttons.some(
      (b) => b !== allowBtn && isClickableButton(b, win) && DENY_LABEL.test(norm(b.textContent))
    );
    if (!hasDeny) return false;
    const bodyText = extractNonButtonText(container, buttons);
    return isConfirmationCardText(bodyText, kind);
  };
  var findConfirmationCard = (allowBtn, kind, win = typeof window !== "undefined" ? window : null) => {
    const dialog = allowBtn.closest('[role="dialog"], [role="alertdialog"], dialog');
    if (dialog) {
      return isValidConfirmationContainer(dialog, allowBtn, kind, win) ? dialog : null;
    }
    let cur = allowBtn.parentElement;
    for (let i = 0; cur && i < MAX_ANCESTOR_DEPTH; i += 1, cur = cur.parentElement) {
      if (isValidConfirmationContainer(cur, allowBtn, kind, win)) {
        return cur;
      }
    }
    return null;
  };

  // src/userscripts/gemini-safe-auto-approve.ts
  (function() {
    "use strict";
    const DEBUG = false;
    const logDebug = (...args) => {
      if (DEBUG) {
        console.info("[gemini-safe-auto-approve]", ...args);
      }
    };
    const handledButtons = /* @__PURE__ */ new WeakSet();
    const pendingButtons = /* @__PURE__ */ new WeakSet();
    const scan = () => {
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
          if (!findConfirmationCard(btn, kind, window)) return;
          handledButtons.add(btn);
          logDebug(`Auto-approving Gemini ${kind} confirmation card`);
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
})();
