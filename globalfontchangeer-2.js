// ==UserScript==
// @name         Global Font Changer
// @namespace    https://github.com/Seduce0068/userscript
// @version      1.4
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/globalfontchangeer-2.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/globalfontchangeer-2.js
// @description  Force all websites to use your favorite font. (三点リーダーのみベースライン寄りに補正 / Shadow DOM対応)
// @author       Gemini
// @match        http://*/*
// @match        https://*/*
// @grant        none
// ==/UserScript==

(function() {
  "use strict";
  const myFonts = '"Noto Sans JP","BIZ UDPGothic",  sans-serif';
  const DEBUG_LOG = false;
  const styleId = "global-font-changer-style";
  if (document.getElementById(styleId)) {
    return;
  }
  const css = `
@font-face {
    font-family: "EllipsisBaselineFix";
    src: local("Arial"), local("Helvetica Neue"), local("Helvetica"), local("Segoe UI"), local("Liberation Sans");
    unicode-range: U+2025-2026, U+22EF;
}
* {
    font-family: "EllipsisBaselineFix", ${myFonts} !important;
}
`;
  const style = document.createElement("style");
  style.id = styleId;
  style.type = "text/css";
  style.textContent = css;
  document.head.appendChild(style);
  function injectStyleIntoRoot(root) {
    if (!root || typeof root.appendChild !== "function") {
      return;
    }
    try {
      const shadowStyle = document.createElement("style");
      shadowStyle.textContent = css;
      root.appendChild(shadowStyle);
      if (DEBUG_LOG) {
        const hostTag = root.host && root.host.tagName ? root.host.tagName : "unknown";
        console.log("[GlobalFontChanger] shadow root style injected:", hostTag);
      }
    } catch (e) {
      if (DEBUG_LOG) {
        console.log("[GlobalFontChanger] shadow root style injection failed:", e);
      }
    }
  }
  function injectIntoExistingShadowRoots(root) {
    let elements;
    try {
      elements = root.querySelectorAll("*");
    } catch (e) {
      return;
    }
    elements.forEach(function(el) {
      if (el.shadowRoot) {
        injectStyleIntoRoot(el.shadowRoot);
        injectIntoExistingShadowRoots(el.shadowRoot);
      }
    });
  }
  if (typeof Element !== "undefined" && Element.prototype && Element.prototype.attachShadow) {
    const originalAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(init) {
      const shadowRoot = originalAttachShadow.call(this, init);
      injectStyleIntoRoot(shadowRoot);
      return shadowRoot;
    };
  }
  injectIntoExistingShadowRoots(document);
  if (DEBUG_LOG) {
    console.log("[GlobalFontChanger] style applied (ellipsis baseline fix + shadow DOM support enabled)");
  }
})();
