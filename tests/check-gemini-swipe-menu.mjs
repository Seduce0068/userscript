import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'gemini-swipe-menu.user.js');
const text = fs.readFileSync(file, 'utf8');
const errors = [];

const headerMatch = text.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
if (!headerMatch) errors.push('メタデータブロックがありません');
const header = headerMatch ? headerMatch[1] : '';
const meta = {};
for (const line of header.split('\n')) {
  const match = line.match(/^\/\/\s+@([a-zA-Z-]+)\s+(.+)$/);
  if (!match) continue;
  if (!meta[match[1]]) meta[match[1]] = [];
  meta[match[1]].push(match[2].trim());
}

for (const key of ['name', 'namespace', 'version', 'match', 'grant', 'run-at']) {
  if (!meta[key]) errors.push('@' + key + ' がありません');
}

const version = (meta.version || [])[0] || '';
if (!/^\d+\.\d+\.\d+$/.test(version)) errors.push('@version が semver ではありません: ' + version);

const grants = (meta.grant || []).map((v) => v.trim());
if (!grants.includes('none')) errors.push('@grant none がありません');
for (const grant of grants) {
  if (grant !== 'none') errors.push('@grant none 以外が残っています: ' + grant);
}

const matches = (meta.match || []).map((v) => v.trim());
if (!matches.some((m) => m === 'https://gemini.google.com/*')) {
  errors.push('@match が https://gemini.google.com/* ではありません');
}

const expectedRawUrl =
  'https://raw.githubusercontent.com/Seduce0068/userscript/master/gemini-swipe-menu.user.js';
for (const key of ['updateURL', 'downloadURL']) {
  const url = (meta[key] || [])[0] || '';
  if (url !== expectedRawUrl) {
    errors.push('@' + key + ' が想定 URL と一致しません: ' + url);
  }
}

try {
  new vm.Script(text, { filename: file });
} catch (error) {
  errors.push('構文エラー: ' + error.message);
}

for (const needle of ['side-nav-menu-button', 'bard-sidenav', 'touchstart', 'touchend', 'passive: true']) {
  if (!text.includes(needle)) errors.push('必須の実装がありません: ' + needle);
}

if (errors.length) {
  console.error('gemini-swipe-menu: FAIL');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}

class MockElement {
  constructor(tagName, opts = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.attrs = new Map(Object.entries(opts.attrs || {}));
    this._classes = new Set(opts.classes || []);
    this.className = (opts.classes || []).join(' ');
    this.rect = opts.rect || { left: 10, top: 10, right: 50, bottom: 50, width: 40, height: 40 };
    this.style = opts.style || { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible' };
    this.scrollWidth = opts.scrollWidth ?? 100;
    this.clientWidth = opts.clientWidth ?? 100;
    this.scrollLeft = opts.scrollLeft ?? 0;
    this.children = [];
    this.parentElement = null;
    this.clickCount = 0;
    this.onClick = null;
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  getAttribute(name) {
    return this.attrs.has(name) ? String(this.attrs.get(name)) : null;
  }
  setAttribute(name, val) {
    this.attrs.set(name, String(val));
  }
  getBoundingClientRect() {
    return this.rect;
  }
  matches(selector) {
    return selector.split(',').map((s) => s.trim()).some((part) => {
      if (part.includes(' ')) {
        const parts = part.split(/\s+/);
        const last = parts[parts.length - 1];
        if (!this.matches(last)) return false;
        let cur = this.parentElement;
        for (let i = parts.length - 2; i >= 0; i -= 1) {
          let found = false;
          while (cur) {
            if (cur.matches(parts[i])) {
              found = true;
              cur = cur.parentElement;
              break;
            }
            cur = cur.parentElement;
          }
          if (!found) return false;
        }
        return true;
      }
      const segments = part.match(/(\.[a-zA-Z0-9_-]+|\[[a-zA-Z0-9_-]+(?:="[^"]*")?\]|[a-zA-Z0-9_-]+)/g) || [];
      if (segments.length === 0) return false;
      return segments.every((seg) => {
        if (seg.startsWith('.')) return this._classes.has(seg.slice(1));
        if (seg.startsWith('[')) {
          const kv = /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(seg);
          if (kv) return this.getAttribute(kv[1]) === kv[2];
          const k = /^\[([a-zA-Z0-9_-]+)\]$/.exec(seg);
          if (k) return this.attrs.has(k[1]);
          return false;
        }
        return seg.toUpperCase() === this.tagName;
      });
    });
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  click() {
    this.clickCount += 1;
    if (this.onClick) this.onClick();
  }
}

function createHarness(setupDom) {
  let now = 10000;
  const listeners = new Map();
  let selectionText = '';

  const rootEl = new MockElement('html');
  const bodyEl = new MockElement('body');
  rootEl.appendChild(bodyEl);
  const handles = setupDom(bodyEl);

  const MockDate = { now: () => now };

  const win = {
    innerWidth: 390,
    getSelection: () => ({ toString: () => selectionText }),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };

  const sandbox = {
    Array,
    RegExp,
    Math,
    String,
    Boolean,
    Date: MockDate,
    console,
    window: win,
    location: { href: 'https://gemini.google.com/app' },
    getComputedStyle: (el) => el.style,
    document: {
      documentElement: rootEl,
      body: bodyEl,
      querySelector: (sel) => rootEl.querySelector(sel),
      querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
    },
  };

  vm.runInNewContext(text, sandbox, { filename: file });

  const emit = (type, event) => {
    for (const fn of listeners.get(type) || []) fn(event);
  };

  const swipe = ({ startX, startY, endX, endY, durationMs = 180, target = bodyEl }) => {
    emit('touchstart', {
      target,
      touches: [{ clientX: startX, clientY: startY }],
    });
    now += Math.floor(durationMs / 2);
    emit('touchmove', {
      target,
      touches: [{ clientX: (startX + endX) / 2, clientY: (startY + endY) / 2 }],
    });
    now += Math.ceil(durationMs / 2);
    emit('touchend', {
      target,
      changedTouches: [{ clientX: endX, clientY: endY }],
    });
  };

  return {
    handles,
    swipe,
    advanceTime: (ms) => { now += ms; },
    setSelection: (s) => { selectionText = s; },
  };
}

// 1. 閉じた状態で左→右スワイプするとハンバーガーメニューをクリックして開く
{
  const h = createHarness((body) => {
    const menuBtn = new MockElement('button', {
      attrs: { 'data-test-id': 'side-nav-menu-button', 'aria-expanded': 'false' },
    });
    const content = new MockElement('main');
    menuBtn.onClick = () => {
      const next = menuBtn.getAttribute('aria-expanded') === 'true' ? 'false' : 'true';
      menuBtn.setAttribute('aria-expanded', next);
    };
    body.appendChild(menuBtn);
    body.appendChild(content);
    return { menuBtn, content };
  });

  h.swipe({ startX: 40, startY: 300, endX: 160, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 1, '左→右スワイプでメニューが開くこと');
  assert.equal(h.handles.menuBtn.getAttribute('aria-expanded'), 'true');

  // 2. 既に開いている状態でさらに左→右スワイプしても閉じない
  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 300, endX: 160, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 1, '開いている状態での左→右スワイプは誤トグルしないこと');

  // 3. 開いている状態で右→左スワイプすると閉じる
  h.advanceTime(600);
  h.swipe({ startX: 240, startY: 300, endX: 110, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 2, '開いている状態での右→左スワイプで閉じること');
  assert.equal(h.handles.menuBtn.getAttribute('aria-expanded'), 'false');

  // 4. 閉じている状態で右→左スワイプしても開かない
  h.advanceTime(600);
  h.swipe({ startX: 240, startY: 300, endX: 110, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 2, '閉じている状態での右→左スワイプは無視されること');
}

// 5. 入力欄内・横スクロール中・縦スクロール・テキスト選択中は発火しない
{
  const h = createHarness((body) => {
    const menuBtn = new MockElement('button', {
      attrs: { 'data-test-id': 'side-nav-menu-button', 'aria-expanded': 'false' },
    });
    const editor = new MockElement('div', { classes: ['ql-editor'], attrs: { contenteditable: 'true' } });
    const pre = new MockElement('pre', {
      style: { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'auto' },
      scrollWidth: 800,
      clientWidth: 320,
      scrollLeft: 120,
    });
    const code = new MockElement('code');
    pre.appendChild(code);
    body.appendChild(menuBtn);
    body.appendChild(editor);
    body.appendChild(pre);
    return { menuBtn, editor, code, pre };
  });

  // 入力欄内
  h.swipe({ startX: 40, startY: 700, endX: 180, endY: 700, target: h.handles.editor });
  assert.equal(h.handles.menuBtn.clickCount, 0, '入力欄内では発火しないこと');

  // 横スクロール中のコードブロック（scrollLeft > 0）
  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300, target: h.handles.code });
  assert.equal(h.handles.menuBtn.clickCount, 0, '横スクロール途中のコードブロックでは発火しないこと');

  // 縦スクロール（dy が大きい）
  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 200, endX: 140, endY: 320 });
  assert.equal(h.handles.menuBtn.clickCount, 0, '縦移動が大きいスワイプでは発火しないこと');

  // テキスト選択中
  h.advanceTime(600);
  h.setSelection('selected text');
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300 });
  assert.equal(h.handles.menuBtn.clickCount, 0, 'テキスト選択中は発火しないこと');
  h.setSelection('');

  // コードブロックの左端（scrollLeft === 0）なら左→右スワイプで開ける
  h.advanceTime(600);
  h.handles.pre.scrollLeft = 0;
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300, target: h.handles.code });
  assert.equal(h.handles.menuBtn.clickCount, 1, 'コードブロック左端からは左→右スワイプで開けること');
}

// 6. aria-label フォールバックと bard-sidenav の rect 判定でも動作する
{
  const h = createHarness((body) => {
    const menuBtn = new MockElement('button', {
      attrs: { 'aria-label': 'メイン メニュー' },
      rect: { left: 12, top: 12, right: 52, bottom: 52, width: 40, height: 40 },
    });
    const sidenav = new MockElement('bard-sidenav', {
      rect: { left: -280, top: 0, right: 0, bottom: 800, width: 280, height: 800 },
    });
    body.appendChild(menuBtn);
    body.appendChild(sidenav);
    return { menuBtn, sidenav };
  });

  h.swipe({ startX: 30, startY: 250, endX: 140, endY: 255 });
  assert.equal(h.handles.menuBtn.clickCount, 1, 'aria-label フォールバックでも開けること');
}

console.log('gemini-swipe-menu: OK (version ' + version + ')');
