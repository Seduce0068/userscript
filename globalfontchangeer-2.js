// ==UserScript==
// @name         Global Font Changer
// @namespace    https://github.com/Seduce0068/userscript
// @version      1.5
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/globalfontchangeer-2.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/globalfontchangeer-2.js
// @description  Force all websites to use your favorite font. (三点リーダー補正 / Shadow DOM対応 / アイコン・等幅・数式保護)
// @author       Gemini
// @match        http://*/*
// @match        https://*/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function() {
  "use strict";
  const MY_FONTS = '"Noto Sans JP", "BIZ UDPGothic", sans-serif, "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji"';
  const DEBUG_LOG = false;
  const INIT_FLAG = /* @__PURE__ */ Symbol.for("global-font-changer-v1.5-initialized");
  const win = window;
  if (win[INIT_FLAG]) {
    return;
  }
  win[INIT_FLAG] = true;
  const STYLE_ID = "global-font-changer-style";
  const EXCLUDE_SELECTORS = [
    "code",
    "code *",
    "pre",
    "pre *",
    "kbd",
    "kbd *",
    "samp",
    "samp *",
    "tt",
    "tt *",
    "var",
    "var *",
    '[class*="icon"]',
    '[class*="Icon"]',
    '[class*="fa-"]',
    ".fa",
    ".fas",
    ".far",
    ".fab",
    ".fal",
    ".fad",
    ".material-icons",
    '[class*="material-symbols"]',
    ".codicon",
    ".glyphicon",
    ".octicon",
    ".katex",
    ".katex *",
    ".MathJax",
    ".MathJax *",
    "mjx-container",
    "mjx-container *",
    ".monaco-editor",
    ".monaco-editor *",
    ".CodeMirror",
    ".CodeMirror *",
    ".cm-editor",
    ".cm-editor *",
    ".ace_editor",
    ".ace_editor *"
  ];
  const targetSelector = "*" + EXCLUDE_SELECTORS.map((sel) => `:not(${sel})`).join("");
  const ellipsisFontFaceCss = `
@font-face {
    font-family: "EllipsisBaselineFix";
    src: local("Arial"), local("Helvetica Neue"), local("Helvetica"), local("Segoe UI"), local("Liberation Sans");
    unicode-range: U+2025-2026;
    font-weight: 100 900;
    font-style: normal;
}
@font-face {
    font-family: "EllipsisBaselineFix";
    src: local("Arial"), local("Helvetica Neue"), local("Helvetica"), local("Segoe UI"), local("Liberation Sans");
    unicode-range: U+2025-2026;
    font-weight: 100 900;
    font-style: italic;
}
`;
  const sharedRuleCss = `
${targetSelector} {
    font-family: "EllipsisBaselineFix", ${MY_FONTS} !important;
}
`;
  const documentCss = ellipsisFontFaceCss + sharedRuleCss;
  const shadowCss = sharedRuleCss;
  function log(...args) {
    if (DEBUG_LOG) {
      console.log("[GlobalFontChanger]", ...args);
    }
  }
  function createConstructableSheet(cssText) {
    if (typeof CSSStyleSheet === "undefined") {
      return null;
    }
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(cssText);
      return sheet;
    } catch (e) {
      log("CSSStyleSheet creation failed, falling back to <style>:", e);
      return null;
    }
  }
  const documentSheet = createConstructableSheet(documentCss);
  const shadowSheet = createConstructableSheet(shadowCss);
  function injectStyleTag(container, cssText) {
    if (!container || typeof container.appendChild !== "function") {
      return false;
    }
    if (typeof container.querySelector === "function" && container.querySelector(`#${STYLE_ID}`)) {
      return true;
    }
    try {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = cssText;
      container.appendChild(style);
      return true;
    } catch (e) {
      log("style tag injection failed:", e);
      return false;
    }
  }
  function applyToDocument() {
    if (documentSheet && "adoptedStyleSheets" in document) {
      try {
        if (!document.adoptedStyleSheets.includes(documentSheet)) {
          document.adoptedStyleSheets = [
            ...document.adoptedStyleSheets,
            documentSheet
          ];
        }
        log("document adoptedStyleSheets applied");
        return;
      } catch (e) {
        log("document adoptedStyleSheets failed, falling back to <style>:", e);
      }
    }
    if (document.getElementById(STYLE_ID)) {
      return;
    }
    const container = document.head || document.documentElement;
    if (container) {
      injectStyleTag(container, documentCss);
      log("document <style> applied");
    } else {
      document.addEventListener(
        "DOMContentLoaded",
        () => {
          const fallbackContainer = document.head || document.documentElement;
          if (fallbackContainer && !document.getElementById(STYLE_ID)) {
            injectStyleTag(fallbackContainer, documentCss);
            log("document <style> applied on DOMContentLoaded");
          }
        },
        { once: true }
      );
    }
  }
  function injectStyleIntoShadowRoot(root) {
    if (!root) {
      return;
    }
    const hostTag = root.host && root.host.tagName ? root.host.tagName : "unknown";
    if (shadowSheet && "adoptedStyleSheets" in root) {
      try {
        if (!root.adoptedStyleSheets.includes(shadowSheet)) {
          root.adoptedStyleSheets = [...root.adoptedStyleSheets, shadowSheet];
          log("shadow root adoptedStyleSheets applied:", hostTag);
        }
        return;
      } catch (e) {
        log("shadow root adoptedStyleSheets failed, falling back:", hostTag, e);
      }
    }
    if (typeof root.getElementById === "function" && root.getElementById(STYLE_ID)) {
      return;
    }
    if (injectStyleTag(root, shadowCss)) {
      log("shadow root <style> applied:", hostTag);
    }
  }
  function injectIntoExistingShadowRoots(root) {
    if (!root || typeof root.querySelectorAll !== "function") {
      return;
    }
    let elements;
    try {
      elements = root.querySelectorAll("*");
    } catch (_) {
      return;
    }
    elements.forEach((el) => {
      if (el.shadowRoot) {
        injectStyleIntoShadowRoot(el.shadowRoot);
        injectIntoExistingShadowRoots(el.shadowRoot);
      }
    });
  }
  if (typeof Element !== "undefined" && Element.prototype && typeof Element.prototype.attachShadow === "function") {
    const originalAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(init) {
      const shadowRoot = originalAttachShadow.call(this, init);
      injectStyleIntoShadowRoot(shadowRoot);
      return shadowRoot;
    };
  }
  applyToDocument();
  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => injectIntoExistingShadowRoots(document),
      { once: true }
    );
  } else {
    injectIntoExistingShadowRoots(document);
  }
  log("initialized (v1.5)");
})();
