// ==UserScript==
// @name         X Video Swipe Blocker (Browser/PWA)
// @namespace    https://github.com/Seduce0068
// @version      1.0.3
// @description  X（Twitter）の動画ビューア（/mediaViewer）で、縦スワイプ・ホイール・矢印キーによる次の動画への連続遷移を遮断する。画像ビューアには影響しない。タップ、横スワイプ、ビューアを閉じる操作はそのまま使える。
// @author       Seduce0068 + Muse
// @match        https://x.com/*
// @match        https://*.x.com/*
// @match        https://twitter.com/*
// @match        https://*.twitter.com/*
// @grant        none
// @run-at       document-start
// @noframes
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/x-video-swipe-blocker.user.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/x-video-swipe-blocker.user.js
// ==/UserScript==

(function() {
  "use strict";
  const DEBUG = false;
  const log = (...args) => {
    if (DEBUG) console.debug("[x-swipe-blocker]", ...args);
  };
  const VIEWER_RE = /^\/[^/]+\/status\/(\d+)\/(mediaViewer|video)(?:\/|\?|$)/;
  function viewerInfo(url) {
    try {
      const u = new URL(url === void 0 ? location.href : url, location.origin);
      const m = u.pathname.match(VIEWER_RE);
      if (!m) return null;
      const rawTweet = u.searchParams.get("currentTweet") || "";
      return {
        key: m[2] === "mediaViewer" ? u.pathname.replace(/\/+$/, "") : "/" + m[1] + "/" + m[2],
        kind: m[2],
        rawTweet
      };
    } catch (_) {
      return null;
    }
  }
  function hasVideoPlayer() {
    return !!(document.querySelector("video") || document.querySelector('[data-testid="videoPlayer"]'));
  }
  function inViewer() {
    const info = viewerInfo();
    return !!info && (info.kind === "video" || hasVideoPlayer());
  }
  let lastToastAt = 0;
  function showToast() {
    const now = Date.now();
    if (now - lastToastAt < 1500) return;
    lastToastAt = now;
    const host = document.body || document.documentElement;
    if (!host) return;
    const el = document.createElement("div");
    el.textContent = "\u6B21\u306E\u52D5\u753B\u3078\u306E\u79FB\u52D5\u306F\u30D6\u30ED\u30C3\u30AF\u4E2D";
    el.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:rgba(0,0,0,.82);color:#fff;padding:8px 14px;border-radius:999px;font-size:13px;z-index:2147483647;pointer-events:none;opacity:0;transition:opacity .2s";
    host.appendChild(el);
    requestAnimationFrame(() => {
      el.style.opacity = "1";
    });
    setTimeout(() => {
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 250);
    }, 1200);
  }
  let anchorKey = "";
  let anchorTweet = "";
  let anchorHref = "";
  let lastHref = "";
  let lastRevertAt = 0;
  function checkAnchor(mode) {
    const href = location.href;
    if (!inViewer()) {
      anchorKey = "";
      anchorTweet = "";
      anchorHref = "";
      lastHref = href;
      return;
    }
    if (href === lastHref && anchorKey) return;
    lastHref = href;
    const info = viewerInfo();
    if (!anchorKey) {
      anchorKey = info.key;
      anchorTweet = info.rawTweet;
      anchorHref = href;
      log("anchor set", anchorKey, anchorTweet || "(pending)");
      return;
    }
    if (!anchorTweet && info.rawTweet) {
      anchorTweet = info.rawTweet;
      anchorHref = href;
      log("anchor tweet set", anchorTweet);
      return;
    }
    if (info.key !== anchorKey || info.rawTweet && info.rawTweet !== anchorTweet) {
      const now = Date.now();
      if (now - lastRevertAt < 1e3) return;
      lastRevertAt = now;
      log("advance detected -> revert", mode, href);
      showToast();
      if (mode === "replaceState" && anchorHref) {
        location.replace(anchorHref);
      } else {
        history.back();
      }
    }
  }
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function(...args) {
      const result = original.apply(this, args);
      checkAnchor(method);
      return result;
    };
  }
  window.addEventListener("popstate", () => checkAnchor("popstate"));
  if (typeof MutationObserver === "function") {
    try {
      new MutationObserver(() => checkAnchor("dom")).observe(document, {
        subtree: true,
        childList: true
      });
    } catch (_) {
    }
  }
  checkAnchor("init");
  const THRESH = 12;
  const LISTEN_OPTS = { capture: true, passive: false };
  let suppressClickUntil = 0;
  function cancel(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function cancelSwipe(e) {
    suppressClickUntil = Date.now() + 400;
    cancel(e);
  }
  window.addEventListener(
    "click",
    (e) => {
      if (!inViewer() || Date.now() >= suppressClickUntil) return;
      log("click suppressed after swipe");
      cancel(e);
    },
    LISTEN_OPTS
  );
  function makeGesture(name, getPoint) {
    const state = { x: 0, y: 0, active: false, vertical: false };
    return {
      start(e) {
        if (!inViewer()) return;
        const p = getPoint(e);
        if (!p) return;
        state.x = p.x;
        state.y = p.y;
        state.active = true;
        state.vertical = false;
      },
      move(e) {
        if (!inViewer() || !state.active) return;
        const p = getPoint(e);
        if (!p) return;
        const dx = Math.abs(p.x - state.x);
        const dy = Math.abs(p.y - state.y);
        if (!state.vertical && dy > THRESH && dy > dx) {
          state.vertical = true;
          log(name + " vertical swipe blocked");
          showToast();
        }
        if (state.vertical) cancelSwipe(e);
      },
      end(e) {
        if (state.vertical && inViewer()) cancelSwipe(e);
        state.active = false;
        state.vertical = false;
      }
    };
  }
  const touchGesture = makeGesture("touch", (e) => {
    const t = e.touches[0] || e.changedTouches[0];
    return t ? { x: t.clientX, y: t.clientY } : null;
  });
  const pointerGesture = makeGesture("pointer", (e) => ({ x: e.clientX, y: e.clientY }));
  window.addEventListener("touchstart", (e) => touchGesture.start(e), LISTEN_OPTS);
  window.addEventListener("touchmove", (e) => touchGesture.move(e), LISTEN_OPTS);
  window.addEventListener("touchend", (e) => touchGesture.end(e), LISTEN_OPTS);
  window.addEventListener("touchcancel", (e) => touchGesture.end(e), LISTEN_OPTS);
  window.addEventListener("pointerdown", (e) => pointerGesture.start(e), LISTEN_OPTS);
  window.addEventListener("pointermove", (e) => pointerGesture.move(e), LISTEN_OPTS);
  window.addEventListener("pointerup", (e) => pointerGesture.end(e), LISTEN_OPTS);
  window.addEventListener("pointercancel", (e) => pointerGesture.end(e), LISTEN_OPTS);
  window.addEventListener(
    "wheel",
    (e) => {
      if (!inViewer()) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      log("wheel blocked");
      showToast();
      cancel(e);
    },
    LISTEN_OPTS
  );
  const NAV_KEYS = ["ArrowUp", "ArrowDown", "PageUp", "PageDown"];
  window.addEventListener(
    "keydown",
    (e) => {
      if (!inViewer() || !NAV_KEYS.includes(e.key)) return;
      const t = e.target;
      const tag = t && t.tagName ? String(t.tagName).toUpperCase() : "";
      if (tag === "INPUT" || tag === "TEXTAREA" || t && t.isContentEditable) return;
      log("key blocked", e.key);
      showToast();
      cancel(e);
    },
    LISTEN_OPTS
  );
  log("loaded on", location.href);
})();
