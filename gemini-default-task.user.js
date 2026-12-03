// ==UserScript==
// @name         Gemini: default to Task mode
// @namespace    https://github.com/Seduce0068
// @version      0.1.0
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

  const LABEL_TASK = 'Task';
  const LABEL_CHAT = 'Chat';

  let switchedFor = null;
  let busy = false;

  const isSelected = (el) =>
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-checked') === 'true' ||
    el.getAttribute('aria-pressed') === 'true' ||
    /(^|[\s_-])(selected|active|checked)([\s_-]|$)/i.test(el.className || '');

  const findToggle = () => {
    const nodes = Array.from(
      document.querySelectorAll('[role="tab"], [role="radio"], [role="button"], button'),
    );
    const exact = (label) => nodes.filter((n) => (n.textContent || '').trim() === label);
    const tasks = exact(LABEL_TASK);
    const chats = exact(LABEL_CHAT);
    for (const task of tasks) {
      const chat = chats.find((c) => c.parentElement === task.parentElement);
      if (chat) return { task, chat };
    }
    return null;
  };

  const trySwitch = () => {
    if (busy) return;
    const key = location.pathname + location.search;
    if (switchedFor === key) return;

    const pair = findToggle();
    if (!pair) return;

    busy = true;
    try {
      if (isSelected(pair.chat) && !isSelected(pair.task)) {
        log('click Task');
        pair.task.click();
      }
      switchedFor = key;
    } finally {
      setTimeout(() => {
        busy = false;
      }, 500);
    }
  };

  const start = () => {
    trySwitch();
    const obs = new MutationObserver(() => trySwitch());
    obs.observe(document.documentElement, { childList: true, subtree: true });

    let href = location.href;
    setInterval(() => {
      if (location.href !== href) {
        href = location.href;
        switchedFor = null;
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
