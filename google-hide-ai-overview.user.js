// ==UserScript==
// @name         Google: hide AI Overview
// @namespace    https://github.com/Seduce0068
// @version      0.3.0
// @description  Google 検索結果の「AI による概要」ブロックを、見出し・本文・「もっと見る」まで含めて非表示にする。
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
    div:has(> #m-x-content),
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

  // 概要本文側の目印（見出しが無い/折りたたまれたレイアウト用）
  const AI_DISCLAIMER_PATTERNS = [
    /AI\s*の回答には間違いが含まれている場合があります/i,
    /AI\s+responses?\s+may\s+include\s+mistakes/i,
    /generative\s+AI\s+is\s+experimental/i,
    /AI\s*による回答には誤りが含まれる場合があります/i,
  ];

  const CONTROL_LABELS = /^(さらに表示|もっと見る|Show more)$/i;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = AI_OVERVIEW_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function norm(value) {
    return (value || '').replace(/\s+/g, ' ').trim();
  }

  function isAIOverviewText(text) {
    return (
      AI_OVERVIEW_PATTERNS.some((p) => p.test(text)) ||
      AI_DISCLAIMER_PATTERNS.some((p) => p.test(text))
    );
  }

  function isAIOverviewMarker(el) {
    const label = norm(el.getAttribute && el.getAttribute('aria-label'));
    const text = norm(el.innerText || el.textContent);
    return isAIOverviewText(label) || isAIOverviewText(text);
  }

  function safeHeightCeiling() {
    return Math.max(1500, window.innerHeight * 0.65);
  }

  function hide(el) {
    if (!el || el.nodeType !== 1) return;
    if (el.dataset && el.dataset[HIDDEN_FLAG] === '1') return;
    if (el.dataset) el.dataset[HIDDEN_FLAG] = '1';
    el.style.setProperty('display', 'none', 'important');
    el.style.setProperty('height', '0', 'important');
    el.style.setProperty('margin', '0', 'important');
    el.style.setProperty('padding', '0', 'important');
    log('hidden', el);
  }

  function findOverviewContainer(marker) {
    let node = marker;
    let best = null;
    for (let i = 0; i < 12; i += 1) {
      const parent = node.parentElement;
      if (!parent) break;
      if (parent === document.body || parent === document.documentElement) break;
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

  // 見出しが h1-h3 でないレイアウト（モバイル）も拾う
  function findTextMarkers() {
    const root = document.querySelector('#main, #center_col, #search, #rso');
    if (!root) return [];
    const found = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    let count = 0;
    while ((node = walker.nextNode()) && count < 3000) {
      count += 1;
      const text = norm(node.nodeValue);
      if (!text || text.length > 200) continue;
      if (!/AI|ai/i.test(text)) continue;
      if (!isAIOverviewText(text)) continue;
      const parent = node.parentElement;
      if (parent && !found.includes(parent)) found.push(parent);
    }
    return found;
  }

  // 「もっと見る」「さらに表示」が AI 概要の一部なら、そのブロックごと隠す
  function hideOverviewControls() {
    const root = document.querySelector('#main, #center_col, #search');
    if (!root) return;
    const controls = root.querySelectorAll('a, button, [role="button"]');
    for (const el of controls) {
      const text = norm(el.textContent);
      if (!CONTROL_LABELS.test(text)) continue;
      if (el.closest('nav, header, [role="navigation"]')) continue;

      // #m-x-content の外側にある「もっと見る」は、その外枠ごと隠す
      const wrapper =
        el.closest('div:has(> #m-x-content)') ||
        el.closest('[data-attrid="AIOverview"], [data-attrid="ai_overview"]');
      if (wrapper) {
        hide(wrapper);
        continue;
      }

      // 見出し・注意書きを含む最小のブロックを探す（#rso などは越えない）
      let block = el.parentElement;
      let target = null;
      for (let i = 0; i < 5 && block; i += 1) {
        if (block === document.body || block === document.documentElement) break;
        if (block.id && NEVER_HIDE_IDS.has(block.id)) break;
        const aio =
          !!block.querySelector('#m-x-content, .gqwIMe, .vA9HTb, .ilUpNd') ||
          /AI による概要|AI の回答には間違い/.test(block.innerText || '');
        if (aio) {
          target = block;
          break;
        }
        block = block.parentElement;
      }

      // 「さらに表示」は AI 概要以外ではほぼ使われない
      if (target && (target !== root || text === 'さらに表示')) hide(target);
    }
  }

  function scan() {
    const markers = new Set();
    document
      .querySelectorAll('h1, h2, h3, [role="heading"], .gqwIMe, .vA9HTb, .ilUpNd')
      .forEach((el) => markers.add(el));
    for (const el of findTextMarkers()) markers.add(el);

    for (const el of markers) {
      if (!isAIOverviewMarker(el)) continue;
      const container = findOverviewContainer(el);
      if (container) hide(container);
    }

    hideOverviewControls();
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
