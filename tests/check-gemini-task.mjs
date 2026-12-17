import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'gemini-default-task.user.js');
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

const match = (meta.match || []).join(' ');
if (!match.includes('https://gemini.google.com/')) errors.push('@match が gemini.google.com ではありません');

for (const key of ['updateURL', 'downloadURL']) {
  const url = (meta[key] || [])[0] || '';
  if (!url.includes('raw/master/gemini-default-task.user.js')) {
    errors.push('@' + key + ' が raw/master を指していません: ' + url);
  }
}

// 構文検証（ユーザースクリプトの IIFE を評価せずコンパイルのみ）
try {
  new vm.Script(text, { filename: file });
} catch (error) {
  errors.push('構文エラー: ' + error.message);
}

for (const needle of ['TASK_LABEL', 'CHAT_LABEL', 'MutationObserver', 'aria-pressed', 'gem-segmented-button']) {
  if (!text.includes(needle)) errors.push('必須の実装がありません: ' + needle);
}

if (errors.length) {
  console.error('gemini-default-task: FAIL');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}

// 振る舞いテスト（VM サンドボックスでトグル検出・新規チャット判定・選択済みスキップを検証）
class MockElement {
  constructor(tagName, textContent = '', attrs = {}, classList = []) {
    this.tagName = tagName.toUpperCase();
    this._text = textContent;
    this.attrs = new Map(Object.entries(attrs));
    this._classes = new Set(classList);
    this.classList = { contains: (c) => this._classes.has(c) };
    this.className = classList.join(' ');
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
  get textContent() {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' ');
  }
  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  matches(selector) {
    return selector.split(',').map((s) => s.trim()).some((part) => {
      if (part.startsWith('.')) return this._classes.has(part.slice(1));
      if (part === this.tagName.toLowerCase()) return true;
      const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(part);
      if (attrMatch) return this.getAttribute(attrMatch[1]) === attrMatch[2];
      return false;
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
  click() {
    this.clickCount += 1;
    if (this.onClick) this.onClick();
  }
  dispatchEvent() {}
}

function runBehaviorTest(pathname, setupDom) {
  const timeouts = [];
  const rootEl = new MockElement('html');
  const bodyEl = new MockElement('body');
  rootEl.appendChild(bodyEl);
  const handles = setupDom(bodyEl);

  const sandbox = {
    Array,
    RegExp,
    MutationObserver: class { observe() {} },
    PointerEvent: undefined,
    console,
    location: { pathname, href: `https://gemini.google.com${pathname}` },
    document: {
      readyState: 'complete',
      documentElement: rootEl,
      querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
      addEventListener() {},
    },
    setTimeout: (fn, ms) => {
      timeouts.push({ fn, ms, ran: false });
      return timeouts.length;
    },
    setInterval: () => 1,
  };
  vm.runInNewContext(text, sandbox, { filename: file });
  for (let i = 0; i < timeouts.length; i += 1) {
    if (!timeouts[i].ran) {
      timeouts[i].ran = true;
      timeouts[i].fn();
    }
  }
  return handles;
}

// 1. 新規チャット (/app) で Chat 選択済み・Task 未選択なら Task を 1 回クリックする
{
  const { chatBtn, taskBtn } = runBehaviorTest('/app', (body) => {
    const row = new MockElement('div', '', { role: 'tablist' }, ['gem-segmented-button-row-channel']);
    const chatWrap = new MockElement('gem-segmented-button', '', {}, ['gem-segmented-button-selected']);
    const chatBtn = new MockElement('button', 'Chat', { 'aria-selected': 'true' });
    const taskWrap = new MockElement('gem-segmented-button', '', {}, []);
    const taskBtn = new MockElement('button', 'Task', { 'aria-selected': 'false' });
    taskBtn.onClick = () => {
      chatBtn.setAttribute('aria-selected', 'false');
      taskBtn.setAttribute('aria-selected', 'true');
    };
    chatWrap.appendChild(chatBtn);
    taskWrap.appendChild(taskBtn);
    row.appendChild(chatWrap);
    row.appendChild(taskWrap);
    body.appendChild(row);
    return { chatBtn, taskBtn };
  });
  assert.equal(taskBtn.clickCount, 1, '新規チャットでは Task を 1 回クリックすること');
  assert.equal(chatBtn.clickCount, 0, 'Chat ボタンはクリックしないこと');
}

// 2. 既存チャット (/app/abc123) では Task をクリックしない
{
  const { taskBtn } = runBehaviorTest('/app/abc123', (body) => {
    const row = new MockElement('div', '', { role: 'tablist' }, ['gem-segmented-button-row-channel']);
    const chatBtn = new MockElement('button', 'Chat', { 'aria-selected': 'true' });
    const taskBtn = new MockElement('button', 'Task', { 'aria-selected': 'false' });
    row.appendChild(chatBtn);
    row.appendChild(taskBtn);
    body.appendChild(row);
    return { taskBtn };
  });
  assert.equal(taskBtn.clickCount, 0, '既存チャットではクリックしないこと');
}

// 3. Task ラッパーが gem-segmented-button-selected ならクリックしない
{
  const { taskBtn } = runBehaviorTest('/u/0/app', (body) => {
    const row = new MockElement('div', '', { role: 'tablist' }, ['gem-segmented-button-row-channel']);
    const chatBtn = new MockElement('button', 'Chat', { 'aria-selected': 'false' });
    const taskWrap = new MockElement('gem-segmented-button', '', {}, ['gem-segmented-button-selected']);
    const taskBtn = new MockElement('button', 'Task', {});
    taskWrap.appendChild(taskBtn);
    row.appendChild(chatBtn);
    row.appendChild(taskWrap);
    body.appendChild(row);
    return { taskBtn };
  });
  assert.equal(taskBtn.clickCount, 0, '既に Task が選択済みならクリックしないこと');
}

console.log('gemini-default-task: OK (version ' + version + ')');
