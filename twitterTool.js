// ==UserScript==

// @name     twitterTool

// @namespace    http://tampermonkey.net/

// @version      1.1
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/twitterTool.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/twitterTool.js

// @description  X (Twitter)の検索結果、タイムラインから、指定したアカウントとキーワードを含むポストを自動的に非表示にします。

// @author       Gemini

// @match        https://x.com/*

// @exclude      https://x.com/settings/*

// @grant        none

// @run-at       document-idle

// ==/UserScript==

(function() {
  "use strict";
  const MUTED_ACCOUNTS = [
    // ここにミュートしたいアカウントのスクリーンネーム (例: 'example_user') を追加してください
  ];
  const MUTED_WORDS = [
    "Song-genics",
    "\u5C71\u4E0A\u5FB9\u4E5F",
    "\u5C71\u4E0A\u88AB\u544A",
    "\u5B89\u500D\u664B\u4E09",
    "\u5B89\u500D\u5143\u9996\u76F8",
    "\u5B89\u500D\u6697\u6BBA",
    "\u5B89\u500D\u9996\u76F8",
    "\u65E7\u7D71\u4E00\u6559\u4F1A",
    "\u7D71\u4E00\u6559\u4F1A",
    "\u30C6\u30ED\u30EA\u30B9\u30C8",
    "\u5B89\u500D\u9996\u76F8\u6697\u6BBA",
    "\u5B89\u500D\u5143\u9996\u76F8\u6697\u6BBA",
    "\u30D5\u30A7\u30DF\u30CB\u30B9\u30C8",
    "\u30D5\u30A7\u30DF",
    "\u30ED\u30EA\u30B3\u30F3",
    "\u30DF\u30B5\u30F3\u30C9\u30EA",
    "\u30C6\u30ED",
    "\u30AB\u30EB\u30C8",
    "\u5B97\u6559\u88AB\u5BB3\u8005",
    "\u5C71\u4E0A",
    "\u5B89\u500D",
    "\u9234\u6728\u30A8\u30A4\u30C8"
    // ここにミュートしたい単語 (例: 'ミュート対象') を追加してください
  ];
  const POST_SELECTOR = '[data-testid="cellInnerDiv"], article[data-testid="tweet"]';
  function checkAndMutePost(postElement) {
    if (!postElement) return;
    if (postElement.getAttribute("data-muted-checked") === "true") {
      return;
    }
    postElement.setAttribute("data-muted-checked", "true");
    let shouldMute = false;
    let muteReason = "";
    try {
      const userLinks = postElement.querySelectorAll('a[href^="/"][role="link"]');
      for (const link of userLinks) {
        const href = link.getAttribute("href");
        if (href && href.startsWith("/")) {
          const hrefParts = href.split("/");
          if (hrefParts.length === 2 && hrefParts[1].length > 0) {
            const screenName = hrefParts[1].toLowerCase();
            if (MUTED_ACCOUNTS.includes(screenName)) {
              shouldMute = true;
              muteReason = `\u30A2\u30AB\u30A6\u30F3\u30C8: @${screenName}`;
              break;
            }
          }
        }
      }
    } catch (e) {
      console.error("[X Mute Script] Mute Check (Account) Error:", e);
    }
    if (!shouldMute) {
      const postText = postElement.innerText || "";
      const normalizedText = postText.toLowerCase();
      for (const word of MUTED_WORDS) {
        if (normalizedText.includes(word.toLowerCase())) {
          shouldMute = true;
          muteReason = `\u5358\u8A9E: "${word}"`;
          break;
        }
      }
    }
    if (shouldMute) {
      console.log(`[X Mute Script] \u30DD\u30B9\u30C8\u3092\u975E\u8868\u793A\u306B\u3057\u307E\u3057\u305F: ${muteReason}`);
      postElement.style.display = "none";
    }
  }
  function muteExistingPosts() {
    const posts = document.querySelectorAll(POST_SELECTOR);
    posts.forEach(checkAndMutePost);
  }
  function observeNewPosts() {
    const targetNode = document.body;
    const config = { childList: true, subtree: true };
    const observer = new MutationObserver((mutationsList, observer2) => {
      for (const mutation of mutationsList) {
        if (mutation.type === "childList") {
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === 1) {
              if (node.matches && node.matches(POST_SELECTOR)) {
                checkAndMutePost(node);
              } else if (node.querySelector) {
                node.querySelectorAll(POST_SELECTOR).forEach(checkAndMutePost);
              }
            }
          });
        }
      }
    });
    observer.observe(targetNode, config);
  }
  window.addEventListener("load", () => {
    muteExistingPosts();
    observeNewPosts();
  });
  let lastUrl = location.href;
  new MutationObserver(() => {
    const url = location.href;
    if (url !== lastUrl) {
      lastUrl = url;
      setTimeout(() => {
        muteExistingPosts();
      }, 1e3);
    }
  }).observe(document, { subtree: true, childList: true });
})();
