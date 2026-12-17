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
  const DEBUG_LOG = false;
  const CELL_SELECTOR = '[data-testid="cellInnerDiv"]';
  const TWEET_SELECTOR = 'article[data-testid="tweet"]';
  const POST_SELECTOR = `${CELL_SELECTOR}, ${TWEET_SELECTOR}`;
  const normalizedMutedAccounts = new Set(
    MUTED_ACCOUNTS.filter((acc) => typeof acc === "string").map((acc) => acc.replace(/^@/, "").trim().toLowerCase()).filter((acc) => acc.length > 0)
  );
  const normalizedMutedWords = MUTED_WORDS.filter((word) => typeof word === "string").map((word) => ({ raw: word, normalized: word.trim().toLowerCase() })).filter((entry) => entry.normalized.length > 0);
  const hasRules = normalizedMutedAccounts.size > 0 || normalizedMutedWords.length > 0;
  function resolvePostContainer(element) {
    if (!element || typeof element.matches !== "function") return null;
    if (element.matches(CELL_SELECTOR)) return element;
    if (element.matches(TWEET_SELECTOR)) {
      return typeof element.closest === "function" && element.closest(CELL_SELECTOR) || element;
    }
    return null;
  }
  function getPostSignature(container) {
    const tweet = container.matches && container.matches(TWEET_SELECTOR) ? container : container.querySelector ? container.querySelector(TWEET_SELECTOR) : null;
    if (!tweet) return "";
    const statusLink = tweet.querySelector ? tweet.querySelector('a[href*="/status/"]') : null;
    const statusHref = statusLink ? statusLink.getAttribute("href") : "";
    if (statusHref) {
      return statusHref.split(/[?#]/, 1)[0];
    }
    const text = (tweet.textContent || "").trim();
    return text ? `text:${text.slice(0, 64)}` : "";
  }
  function extractScreenName(href) {
    if (!href || !href.startsWith("/")) return "";
    const pathOnly = href.split(/[?#]/, 1)[0];
    const parts = pathOnly.split("/");
    if (parts.length === 2 && parts[1].length > 0) {
      return parts[1].toLowerCase();
    }
    return "";
  }
  function checkAndMutePost(postElement) {
    const container = resolvePostContainer(postElement);
    if (!container) return;
    const signature = getPostSignature(container);
    if (!signature) return;
    if (container.getAttribute("data-muted-signature") === signature) {
      return;
    }
    container.setAttribute("data-muted-signature", signature);
    let shouldMute = false;
    let muteReason = "";
    if (normalizedMutedAccounts.size > 0) {
      try {
        const userLinks = container.querySelectorAll('a[href^="/"][role="link"]');
        for (const link of userLinks) {
          const screenName = extractScreenName(link.getAttribute("href"));
          if (screenName && normalizedMutedAccounts.has(screenName)) {
            shouldMute = true;
            muteReason = `\u30A2\u30AB\u30A6\u30F3\u30C8: @${screenName}`;
            break;
          }
        }
      } catch (e) {
        if (DEBUG_LOG) {
          console.error("[X Mute Script] Mute Check (Account) Error:", e);
        }
      }
    }
    if (!shouldMute && normalizedMutedWords.length > 0) {
      const normalizedText = (container.textContent || "").toLowerCase();
      for (const entry of normalizedMutedWords) {
        if (normalizedText.includes(entry.normalized)) {
          shouldMute = true;
          muteReason = `\u5358\u8A9E: "${entry.raw}"`;
          break;
        }
      }
    }
    if (shouldMute) {
      if (DEBUG_LOG) {
        console.log(`[X Mute Script] \u30DD\u30B9\u30C8\u3092\u975E\u8868\u793A\u306B\u3057\u307E\u3057\u305F: ${muteReason}`);
      }
      container.style.display = "none";
      container.setAttribute("data-muted-hidden", "true");
    } else if (container.getAttribute("data-muted-hidden") === "true") {
      container.style.display = "";
      container.removeAttribute("data-muted-hidden");
    }
  }
  function muteExistingPosts() {
    const posts = document.querySelectorAll(POST_SELECTOR);
    posts.forEach(checkAndMutePost);
  }
  let lastUrl = location.href;
  let urlRecheckTimer = null;
  function handleUrlChange() {
    const url = location.href;
    if (url === lastUrl) return;
    lastUrl = url;
    if (urlRecheckTimer !== null) {
      clearTimeout(urlRecheckTimer);
    }
    urlRecheckTimer = setTimeout(() => {
      urlRecheckTimer = null;
      muteExistingPosts();
    }, 1e3);
  }
  function handleAddedNode(node) {
    if (!(node instanceof Element)) return;
    if (node.matches(POST_SELECTOR)) {
      checkAndMutePost(node);
      return;
    }
    const parentContainer = node.closest(POST_SELECTOR);
    if (parentContainer) {
      if (parentContainer.hasAttribute("data-muted-signature")) {
        parentContainer.removeAttribute("data-muted-signature");
      }
      checkAndMutePost(parentContainer);
      return;
    }
    node.querySelectorAll(POST_SELECTOR).forEach(checkAndMutePost);
  }
  function observeNewPosts() {
    const targetNode = document.body;
    if (!targetNode) return;
    const observer = new MutationObserver((mutationsList) => {
      for (const mutation of mutationsList) {
        if (mutation.type === "childList") {
          mutation.addedNodes.forEach(handleAddedNode);
        }
      }
      handleUrlChange();
    });
    observer.observe(targetNode, { childList: true, subtree: true });
    window.addEventListener("popstate", handleUrlChange);
  }
  function startMuting() {
    if (!hasRules || !document.body) return;
    muteExistingPosts();
    observeNewPosts();
  }
  if (document.readyState === "complete") {
    startMuting();
  } else {
    window.addEventListener("load", startMuting, { once: true });
  }
})();
