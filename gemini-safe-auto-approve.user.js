// ==UserScript==
// @name         Gemini: safe allowlist auto-approve for pc-cli DSH dispatch
// @namespace    https://github.com/Seduce0068
// @version      0.1.0
// @description  Gemini Task の確認カードのうち、安全な単一 pc-cli call pc.dsh_run_start コマンドだけを厳格ホワイトリストで自動許可する（それ以外は手動確認のまま）。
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
  const SETTLE_DELAY_MS = 600;
  const ALLOWED_CWD_PREFIXES = [
    "/home/koppe/\u30C9\u30AD\u30E5\u30E1\u30F3\u30C8/\u4F5C\u696D\u7528",
    "/home/koppe/document/deepseek-harness/default-workspace",
    "/home/koppe/.agents/references",
    "/home/koppe/work-ci-fixes"
  ];
  const ALLOWED_MODES = /* @__PURE__ */ new Set(["workspace-write", "read-only"]);
  const ALLOWED_KEYS = /* @__PURE__ */ new Set(["cwd", "permission_mode", "prompt", "add_dirs", "timeout_secs"]);
  const norm = (value) => (value || "").replace(/\s+/g, " ").trim();
  const isAllowedPath = (p) => {
    if (typeof p !== "string" || !p.startsWith("/")) return false;
    if (p.includes("..") || p.includes("\0")) return false;
    return ALLOWED_CWD_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
  };
  const isSafeDshDispatchCommand = (rawCommand) => {
    const trimmed = rawCommand.trim();
    const prefix = "pc-cli call pc.dsh_run_start '";
    if (!trimmed.startsWith(prefix) || !trimmed.endsWith("'")) {
      return false;
    }
    const inner = trimmed.slice(prefix.length, -1);
    if (inner.includes("'")) {
      return false;
    }
    let payload;
    try {
      payload = JSON.parse(inner);
    } catch {
      return false;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return false;
    }
    const record = payload;
    for (const key of Object.keys(record)) {
      if (!ALLOWED_KEYS.has(key)) return false;
    }
    if (typeof record.prompt !== "string" || record.prompt.trim().length === 0) {
      return false;
    }
    if (record.permission_mode !== void 0) {
      if (typeof record.permission_mode !== "string" || !ALLOWED_MODES.has(record.permission_mode)) {
        return false;
      }
    }
    if (!isAllowedPath(record.cwd)) {
      return false;
    }
    if (record.add_dirs !== void 0) {
      if (!Array.isArray(record.add_dirs) || !record.add_dirs.every(isAllowedPath)) {
        return false;
      }
    }
    if (record.timeout_secs !== void 0) {
      if (typeof record.timeout_secs !== "number" || !Number.isFinite(record.timeout_secs) || record.timeout_secs < 30 || record.timeout_secs > 1800) {
        return false;
      }
    }
    return true;
  };
  const extractCommandFromCard = (card) => {
    const codeNodes = Array.from(card.querySelectorAll("pre, code"));
    for (const node of codeNodes) {
      const text = (node.textContent || "").trim();
      if (text.includes("pc-cli call pc.dsh_run_start")) {
        return text;
      }
    }
    const full = card.textContent || "";
    const idx = full.indexOf("pc-cli call pc.dsh_run_start '");
    if (idx === -1) return null;
    const afterStart = full.slice(idx);
    const endQuote = afterStart.indexOf("'", "pc-cli call pc.dsh_run_start '".length);
    if (endQuote === -1) return null;
    const candidate = afterStart.slice(0, endQuote + 1);
    const trailingLine = afterStart.slice(endQuote + 1).split("\n")[0] || "";
    if (trailingLine.trim().length > 0 && !trailingLine.trim().startsWith("\u2022 Cwd:")) {
      return null;
    }
    return candidate;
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
      if (hasDeny) {
        const text = cur.textContent || "";
        if (text.includes("pc-cli call pc.dsh_run_start") && (text.includes("potentially unsafe") || text.includes("\u30B3\u30DE\u30F3\u30C9\u5B9F\u884C") || text.includes("Cwd:"))) {
          return cur;
        }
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
        console.info("[gemini-safe-auto-approve] Auto-approving allowlisted pc-cli DSH dispatch");
        btn.click();
      }, SETTLE_DELAY_MS);
    }
  };
  const g = globalThis;
  if (typeof g.__GEMINI_SAFE_AUTO_APPROVE_TEST__ === "boolean" && g.__GEMINI_SAFE_AUTO_APPROVE_TEST__) {
    g.__geminiSafeAutoApprove = { isSafeDshDispatchCommand, isAllowedPath };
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
