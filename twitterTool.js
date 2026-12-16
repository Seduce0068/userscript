// ==UserScript==

// @name     twitterTool

// @namespace    https://github.com/Seduce0068/userscript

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
  const MUTED_WORDS = [];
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
            if (MUTED_ACCOUNTS.some((acc) => typeof acc === "string" && acc.replace(/^@/, "").trim().toLowerCase() === screenName)) {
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
        const normalizedWord = typeof word === "string" ? word.trim().toLowerCase() : "";
        if (normalizedWord && normalizedText.includes(normalizedWord)) {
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
  function startMuting() {
    if (!document.body) return;
    muteExistingPosts();
    observeNewPosts();
  }
  if (document.readyState === "complete") {
    startMuting();
  } else {
    window.addEventListener("load", startMuting, { once: true });
  }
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
