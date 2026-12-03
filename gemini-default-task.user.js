// ==UserScript==
// @name         Gemini: default to Task mode
// @namespace    https://github.com/Seduce0068
// @version      0.2.0
// @description  Gemini Web の Chat/Task トグルを、新規チャット時に Task 側へ寄せる。
// @author       Seduce0068 + opencode
// @match        https://gemini.google.com/*
// @grant        none
// @run-at       document-idle
// @noframes
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/gemini-default-task.user.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/gemini-default-task.user.js
// ==/UserScript==

(function () {
  'use strict';

  const DEBUG = false;
  const log = (...args) => {
    if (DEBUG) console.debug('[gemini-default-task]', ...args);
  };

  // 実 DOM は英語 UI が既定。日本語 UI も拾う。
  const TASK_LABEL = /^(task|タスク)$/i;
  const CHAT_LABEL = /^(chat|チャット)$/i;
  const MAX_ATTEMPTS = 8;

  const norm = (value) => (value || '').replace(/\s+/g, ' ').trim();

  let state = { key: null, done: false, attempts: 0, busy: false };

  const isNewChat = () => /^\/(u\/\d+\/)?app\/?$/.test(location.pathname);

  const isSelected = (el) => {
    if (!el) return false;
    if (
      el.getAttribute('aria-selected') === 'true' ||
      el.getAttribute('aria-checked') === 'true' ||
      el.getAttribute('aria-pressed') === 'true'
    ) {
      return true;
    }
    // Gemini の実装: 選択状態はボタンを包む gem-segmented-button のクラスにも出る
    const wrapper = el.closest('gem-segmented-button');
    if (wrapper && wrapper.classList.contains('gem-segmented-button-selected')) return true;
    return /(^|[\s_-])(selected|active|checked)([\s_-]|$)/i.test(el.className || '');
  };

  const findToggle = () => {
    const nodes = Array.from(
      document.querySelectorAll('button, [role="tab"], [role="radio"], [role="button"]'),
    );
    const tasks = nodes.filter((n) => TASK_LABEL.test(norm(n.textContent)));
    const chats = nodes.filter((n) => CHAT_LABEL.test(norm(n.textContent)));

    for (const task of tasks) {
      for (const chat of chats) {
        // 実 DOM: 2 つの gem-segmented-button が同じ row に入る
        const row = task.closest(
          '.gem-segmented-button-row-channel, gem-segmented-button-row, [role="group"], [role="tablist"]',
        );
        if (row && row.contains(chat)) return { task, chat };

        // フォールバック: ボタンが少数の共通祖先
        let ancestor = task.parentElement;
        for (let i = 0; ancestor && i < 6; i += 1, ancestor = ancestor.parentElement) {
          if (ancestor.contains(chat) && ancestor.querySelectorAll('button').length <= 4) {
            return { task, chat };
          }
        }
      }
    }
    return null;
  };

  const click = (el) => {
    // Angular Material は click で反応するが、実測で効かない場合に備えてポインタ列も送る
    el.click();
    if (typeof PointerEvent === 'function') {
      const opts = { bubbles: true, cancelable: true, composed: true, button: 0 };
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      el.dispatchEvent(new PointerEvent('pointerup', opts));
    }
  };

  const verify = (task, chat, onResult) => {
    let waited = 0;
    const tick = () => {
      if (isSelected(task) && !isSelected(chat)) {
        onResult(true);
        return;
      }
      waited += 150;
      if (waited >= 1200) {
        onResult(false);
        return;
      }
      setTimeout(tick, 150);
    };
    setTimeout(tick, 150);
  };

  const trySwitch = () => {
    if (!isNewChat()) return;

    const key = location.pathname;
    if (state.key !== key) {
      state = { key, done: false, attempts: 0, busy: false };
    }
    if (state.done || state.busy) return;

    const pair = findToggle();
    if (!pair) return;

    if (isSelected(pair.task)) {
      state.done = true;
      return;
    }

    // Chat の選択が確認できない場合も、Task が未選択なら 1 回は試す
    state.busy = true;
    state.attempts += 1;
    log('click Task', state.attempts);
    click(pair.task);

    verify(pair.task, pair.chat, (ok) => {
      state.busy = false;
      if (ok) {
        state.done = true;
        log('Task selected');
        return;
      }
      if (state.attempts >= MAX_ATTEMPTS) {
        state.done = true;
        log('giving up after', state.attempts, 'attempts');
      }
    });
  };

  const start = () => {
    trySwitch();
    const obs = new MutationObserver(() => trySwitch());
    obs.observe(document.documentElement, { childList: true, subtree: true });

    let href = location.href;
    setInterval(() => {
      if (location.href !== href) {
        href = location.href;
        state = { key: null, done: false, attempts: 0, busy: false };
        trySwitch();
      }
    }, 800);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
