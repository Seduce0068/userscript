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

for (const needle of ['side-nav-menu-button', 'bard-sidenav', 'touchstart', 'touchend', 'passive: true', 'capture: true']) {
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
  const listenerOpts = new Map();
  let selectionText = '';

  const rootEl = new MockElement('html');
  const bodyEl = new MockElement('body');
  rootEl.appendChild(bodyEl);
  const handles = setupDom(bodyEl);

  const MockDate = { now: () => now };

  const win = {
    innerWidth: 390,
    getSelection: () => ({ toString: () => selectionText }),
    addEventListener: (type, fn, opts) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      listenerOpts.set(type, opts);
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

  const swipe = ({ startX, startY, endX, endY, durationMs = 180, target = bodyEl, cancel = false }) => {
    emit('touchstart', {
      target,
      touches: [{ clientX: startX, clientY: startY }],
    });
    now += Math.floor(durationMs / 2);
    emit('touchmove', {
      target,
      touches: [{ clientX: (startX + endX) / 2, clientY: (startY + endY) / 2 }],
    });
    if (cancel) {
      emit('touchcancel', { target });
      return;
    }
    now += Math.ceil(durationMs / 2);
    emit('touchend', {
      target,
      changedTouches: [{ clientX: endX, clientY: endY }],
    });
  };

  return {
    handles,
    listeners,
    listenerOpts,
    sandbox,
    swipe,
    emit,
    advanceTime: (ms) => { now += ms; },
    setSelection: (s) => { selectionText = s; },
  };
}

// 1. リスナー登録オプションと二重注入ガードの検証
{
  const h = createHarness(() => ({}));
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    const opts = h.listenerOpts.get(type);
    assert.equal(opts?.passive, true, `${type} は passive: true で登録されること`);
    assert.equal(opts?.capture, true, `${type} は capture: true で登録されること`);
    assert.equal(h.listeners.get(type)?.length, 1);
  }
  // 2 回目実行してもリスナーが重複しないこと
  vm.runInNewContext(text, h.sandbox, { filename: file });
  assert.equal(h.listeners.get('touchstart')?.length, 1, '二重注入時にリスナーが重複しないこと');
}

// 2. 開閉トグルと誤トグル防止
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

  // クールダウン中（400ms 未満）は連続発火しない
  h.advanceTime(100);
  h.swipe({ startX: 240, startY: 300, endX: 110, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 1, 'クールダウン中は発火しないこと');

  // 既に開いている状態でさらに左→右スワイプしても閉じない
  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 300, endX: 160, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 1, '開いている状態での左→右スワイプは誤トグルしないこと');

  // 開いている状態で右→左スワイプすると閉じる
  h.advanceTime(600);
  h.swipe({ startX: 240, startY: 300, endX: 110, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 2, '開いている状態での右→左スワイプで閉じること');

  // 閉じている状態で右→左スワイプしても開かない
  h.advanceTime(600);
  h.swipe({ startX: 240, startY: 300, endX: 110, endY: 305, target: h.handles.content });
  assert.equal(h.handles.menuBtn.clickCount, 2, '閉じている状態での右→左スワイプは無視されること');
}

// 3. 各種ガード分岐（入力欄・横スクロール・縦スクロール・テキスト選択・ダイアログ・時間超過・短距離・右端開始・touchcancel）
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
    const dialog = new MockElement('div', {
      attrs: { role: 'dialog' },
      style: { display: 'none', visibility: 'hidden', opacity: '0' },
    });
    body.appendChild(menuBtn);
    body.appendChild(editor);
    body.appendChild(pre);
    body.appendChild(dialog);
    return { menuBtn, editor, code, pre, dialog };
  });

  h.swipe({ startX: 40, startY: 700, endX: 180, endY: 700, target: h.handles.editor });
  assert.equal(h.handles.menuBtn.clickCount, 0, '入力欄内では発火しないこと');

  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300, target: h.handles.code });
  assert.equal(h.handles.menuBtn.clickCount, 0, '横スクロール途中のコードブロックでは発火しないこと');

  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 200, endX: 140, endY: 320 });
  assert.equal(h.handles.menuBtn.clickCount, 0, '縦移動が大きいスワイプでは発火しないこと');

  h.advanceTime(600);
  h.setSelection('selected text');
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300 });
  assert.equal(h.handles.menuBtn.clickCount, 0, 'テキスト選択中は発火しないこと');
  h.setSelection('');

  // ダイアログ表示中
  h.advanceTime(600);
  h.handles.dialog.style = { display: 'block', visibility: 'visible', opacity: '1' };
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300 });
  assert.equal(h.handles.menuBtn.clickCount, 0, 'ダイアログ表示中は発火しないこと');
  h.handles.dialog.style = { display: 'none', visibility: 'hidden', opacity: '0' };

  // 時間超過 (> 650ms)
  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300, durationMs: 800 });
  assert.equal(h.handles.menuBtn.clickCount, 0, '時間超過のスワイプでは発火しないこと');

  // 最小距離未満 (< 64px)
  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 300, endX: 90, endY: 300 });
  assert.equal(h.handles.menuBtn.clickCount, 0, '距離不足のスワイプでは発火しないこと');

  // 開始位置が画面右端 15% 以内 (> 390 * 0.85 = 331.5)
  h.advanceTime(600);
  h.swipe({ startX: 350, startY: 300, endX: 430, endY: 300 });
  assert.equal(h.handles.menuBtn.clickCount, 0, '右端開始では開くスワイプが発火しないこと');

  // touchcancel で中断された場合は発火しない
  h.advanceTime(600);
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300, cancel: true });
  assert.equal(h.handles.menuBtn.clickCount, 0, 'touchcancel 時は発火しないこと');

  // コードブロック左端なら左→右スワイプで開ける
  h.advanceTime(600);
  h.handles.pre.scrollLeft = 0;
  h.swipe({ startX: 40, startY: 300, endX: 180, endY: 300, target: h.handles.code });
  assert.equal(h.handles.menuBtn.clickCount, 1, 'コードブロック左端からは左→右スワイプで開けること');
}

// 4. 最初の nav が非表示でも backdrop 可視なら開状態と判定し、ボタン非表示時は backdrop クリックで閉じる
{
  const h = createHarness((body) => {
    const hiddenNav = new MockElement('bard-sidenav', {
      style: { display: 'none', visibility: 'hidden', opacity: '0' },
      rect: { left: -280, top: 0, right: 0, bottom: 800, width: 280, height: 800 },
    });
    const backdrop = new MockElement('div', {
      classes: ['mat-drawer-backdrop', 'mat-drawer-shown'],
      rect: { left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 },
    });
    body.appendChild(hiddenNav);
    body.appendChild(backdrop);
    return { hiddenNav, backdrop };
  });

  h.swipe({ startX: 250, startY: 300, endX: 120, endY: 302 });
  assert.equal(h.handles.backdrop.clickCount, 1, '先頭 nav 非表示でも backdrop 可視なら右→左スワイプで閉じられること');
}

// 5. aria-label フォールバック（画面外ボタン除外 & メインメニュー検出）とメニュー不在時の安全終了
{
  const h = createHarness((body) => {
    const offscreenBtn = new MockElement('button', {
      attrs: { 'aria-label': 'メイン メニュー' },
      rect: { left: -100, top: 12, right: -60, bottom: 52, width: 40, height: 40 },
    });
    const menuBtn = new MockElement('button', {
      attrs: { 'aria-label': 'メイン メニュー' },
      rect: { left: 12, top: 12, right: 52, bottom: 52, width: 40, height: 40 },
    });
    const sidenav = new MockElement('bard-sidenav', {
      rect: { left: -280, top: 0, right: 0, bottom: 800, width: 280, height: 800 },
    });
    body.appendChild(offscreenBtn);
    body.appendChild(menuBtn);
    body.appendChild(sidenav);
    return { offscreenBtn, menuBtn };
  });

  h.swipe({ startX: 30, startY: 250, endX: 140, endY: 255 });
  assert.equal(h.handles.offscreenBtn.clickCount, 0, '画面外のボタンは誤クリックしないこと');
  assert.equal(h.handles.menuBtn.clickCount, 1, '可視の aria-label フォールバックボタンをクリックすること');
}

console.log('gemini-swipe-menu: OK (version ' + version + ')');
