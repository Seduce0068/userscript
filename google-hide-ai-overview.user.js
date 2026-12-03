// ==UserScript==
// @name         Google: hide AI Overview
// @namespace    https://github.com/Seduce0068
// @version      0.2.0
// @description  Google 検索結果の「AI による概要」ブロックを非表示にする。CSS と DOM スキャナの二段構え。
// @author       Seduce0068 + opencode
// @match        *://www.google.com/search*
// @match        *://www.google.co.jp/search*
// @grant        none
// @run-at       document-start
// @noframes
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/google-hide-ai-overview.user.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/google-hide-ai-overview.user.js
// ==/UserScript==

(function () {
  'use strict';

  const DEBUG = false;
  const log = (...args) => {
    if (DEBUG) console.debug('[google-hide-ai-overview]', ...args);
  };

  const STYLE_ID = 'hide-ai-overview-style';
  const HIDDEN_FLAG = 'aioHidden';

  // これ以上は隠さない（検索結果全体を消さないための境界）
  const NEVER_HIDE_IDS = new Set([
    'center_col',
    'rso',
    'search',
    'main',
    'rcnt',
    'res',
    'botstuff',
  ]);

  const AI_OVERVIEW_CSS = `
    #m-x-content,
    div[data-hveid]:has(> #m-x-content),
    div[data-attrid="AIOverview"],
    div[data-attrid="ai_overview"],
    div[aria-label="AI Overview"],
    div[aria-label="AI overview"] {
      display: none !important;
      visibility: hidden !important;
      height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
    }
  `;

  const AI_OVERVIEW_PATTERNS = [
    /^\s*ai\s+overview\b/i,
    /^\s*ai\s*(?:による)?\s*概要/i,
    /^\s*ai[-\s]?alap/i,
    /^\s*ki[-\s]?übersicht/i,
    /\baperçu\s+ia\b/i,
    /\bvista\s+general\s+(?:de\s+)?ia\b/i,
    /\bpanoramica\s+ia\b/i,
    /^\s*ai[-\s]?overzicht/i,
    /\bprzegląd\s+ai\b/i,
    /^\s*resumen\s+(?:con\s+)?ia\b/i,
  ];

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = AI_OVERVIEW_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function isAIOverviewHeading(el) {
    const label = (el.getAttribute('aria-label') || '').trim();
    const text = ((el.innerText || el.textContent) || '').trim();
    return AI_OVERVIEW_PATTERNS.some((p) => (label && p.test(label)) || (text && p.test(text)));
  }

  function safeHeightCeiling() {
    return Math.max(1500, window.innerHeight * 0.65);
  }

  function findOverviewContainer(heading) {
    let node = heading;
    let best = null;
    for (let i = 0; i < 12; i += 1) {
      const parent = node.parentElement;
      if (!parent) break;
      if (parent.id && NEVER_HIDE_IDS.has(parent.id)) break;
      if (parent.getAttribute && parent.getAttribute('role') === 'main') break;

      // 検索結果全体を包む領域には触れない
      if (parent.querySelector('#rso, #center_col, #search, #botstuff')) break;

      // 他の結果ブロック（data-hveid）を含むなら、そこは隠さない
      if (parent.querySelectorAll('[data-hveid]').length > 0) break;

      const rect = parent.getBoundingClientRect();
      if (rect.height > safeHeightCeiling()) break;

      // 高さ 0 のレイアウト用ラッパーは通過する
      if (rect.height < 20) {
        node = parent;
        continue;
      }

      const attrid = (parent.getAttribute('data-attrid') || '').toLowerCase();
      if (attrid === 'aioverview' || attrid === 'ai_overview') return parent;

      // 単独の結果ブロック境界なら、そこで止めて隠す
      if (parent.hasAttribute('data-hveid')) return parent;

      best = parent;
      node = parent;
    }
    // 最後の候補が他の結果を含むなら隠さない
    if (best && best.querySelectorAll('[data-hveid]').length > 0) return null;
    return best;
  }

  function scan() {
    const candidates = document.querySelectorAll('h1, h2, h3, [role="heading"]');
    for (const el of candidates) {
      if (!isAIOverviewHeading(el)) continue;
      const container = findOverviewContainer(el);
      if (!container) continue;
      if (container.dataset && container.dataset[HIDDEN_FLAG] === '1') continue;
      if (container.dataset) container.dataset[HIDDEN_FLAG] = '1';
      container.style.setProperty('display', 'none', 'important');
      log('hidden', container);
    }
  }

  function start() {
    ensureStyle();
    scan();
    let timer = null;
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        scan();
      }, 150);
    };
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
    ensureStyle();
  } else {
    start();
  }
})();
