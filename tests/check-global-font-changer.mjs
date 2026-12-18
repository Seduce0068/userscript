import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'globalfontchangeer-2.js');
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
if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) {
  errors.push('@version の形式が不正です: ' + version);
}

const runAt = (meta['run-at'] || [])[0] || '';
if (runAt !== 'document-start') {
  errors.push('@run-at が document-start ではありません: ' + runAt);
}

for (const key of ['updateURL', 'downloadURL']) {
  const url = (meta[key] || [])[0] || '';
  if (!url.includes('raw/master/globalfontchangeer-2.js')) {
    errors.push('@' + key + ' が raw/master/globalfontchangeer-2.js を指していません: ' + url);
  }
}

try {
  new vm.Script(text, { filename: file });
} catch (error) {
  errors.push('構文エラー: ' + error.message);
}

// 1. adoptedStyleSheets 対応環境での実行テスト（document-start + Shadow DOM + 重複防止）
function runAdoptedStyleSheetsTest() {
  const createdSheets = [];
  class MockCSSStyleSheet {
    constructor() {
      this.cssText = '';
      createdSheets.push(this);
    }
    replaceSync(css) {
      this.cssText = css;
    }
  }

  const domContentLoadedHandlers = [];
  const existingShadowRoot = {
    host: { tagName: 'EXISTING-COMP' },
    adoptedStyleSheets: [],
    querySelectorAll: () => [],
  };
  const mockDoc = {
    readyState: 'loading',
    head: null,
    documentElement: null,
    adoptedStyleSheets: [],
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    querySelectorAll: () => [{ shadowRoot: existingShadowRoot }],
    addEventListener: (ev, fn) => {
      if (ev === 'DOMContentLoaded') domContentLoadedHandlers.push(fn);
    },
  };

  function MockElement() {}
  MockElement.prototype.attachShadow = function () {
    return {
      host: { tagName: 'DYNAMIC-COMP' },
      adoptedStyleSheets: [],
      querySelectorAll: () => [],
    };
  };

  const sandbox = {
    window: {},
    document: mockDoc,
    Element: MockElement,
    CSSStyleSheet: MockCSSStyleSheet,
    console,
    Symbol,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(text, sandbox, { filename: file });

  if (mockDoc.adoptedStyleSheets.length !== 1) {
    errors.push('document.adoptedStyleSheets にシートが1つ適用されていません');
  } else {
    const docCss = mockDoc.adoptedStyleSheets[0].cssText;
    if (!docCss.includes('@font-face') || !docCss.includes('font-weight: 100 900')) {
      errors.push('ドキュメント側 CSS に @font-face (font-weight: 100 900) がありません');
    }
    if (!docCss.includes(':not(code):not(code *)') || !docCss.includes(':not(.katex)')) {
      errors.push('アイコン・等幅・数式の除外セレクタが不足しています');
    }
    if (docCss.includes('U+22EF')) {
      errors.push('U+22EF が unicode-range に残っています');
    }
  }

  // 動的 Shadow DOM 生成テスト（重複呼び出し耐性も確認）
  const el = new MockElement();
  const dynRoot = el.attachShadow({ mode: 'closed' });
  if (dynRoot.adoptedStyleSheets.length !== 1) {
    errors.push('attachShadow で生成された ShadowRoot にシートが適用されていません');
  } else if (dynRoot.adoptedStyleSheets[0].cssText.includes('@font-face')) {
    errors.push('Shadow DOM 用 CSS に不要な @font-face が含まれています');
  }

  // DOMContentLoaded 発火で既存（Declarative）Shadow DOM にも適用されること
  for (const fn of domContentLoadedHandlers) fn();
  if (existingShadowRoot.adoptedStyleSheets.length !== 1) {
    errors.push('DOMContentLoaded 後の既存 ShadowRoot へシートが適用されていません');
  }
  // 2回走っても重複しないこと
  for (const fn of domContentLoadedHandlers) fn();
  if (existingShadowRoot.adoptedStyleSheets.length !== 1) {
    errors.push('ShadowRoot の adoptedStyleSheets が重複注入されました');
  }
}

// 2. CSSStyleSheet 非対応時の <style> フォールバック＆重複防止テスト
function runStyleFallbackTest() {
  const appended = [];
  const mockHead = {
    children: appended,
    appendChild(node) {
      appended.push(node);
    },
    querySelector(sel) {
      return appended.find((n) => '#' + n.id === sel) || null;
    },
  };
  const shadowAppended = [];
  const existingShadowRoot = {
    host: { tagName: 'LEGACY-COMP' },
    appendChild(node) {
      shadowAppended.push(node);
    },
    getElementById(id) {
      return shadowAppended.find((n) => n.id === id) || null;
    },
    querySelector(sel) {
      return shadowAppended.find((n) => '#' + n.id === sel) || null;
    },
    querySelectorAll: () => [],
  };
  const mockDoc = {
    readyState: 'complete',
    head: mockHead,
    documentElement: mockHead,
    getElementById: (id) => appended.find((n) => n.id === id) || null,
    createElement: () => ({ id: '', textContent: '' }),
    querySelectorAll: () => [{ shadowRoot: existingShadowRoot }],
    addEventListener: () => {},
  };

  function MockElement() {}
  MockElement.prototype.attachShadow = function () {
    return existingShadowRoot;
  };

  const sandbox = {
    window: {},
    document: mockDoc,
    Element: MockElement,
    console,
    Symbol,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(text, sandbox, { filename: file });

  if (appended.length !== 1) {
    errors.push('フォールバック時に document へ <style> が1つ注入されていません');
  }
  if (shadowAppended.length !== 1) {
    errors.push('フォールバック時に既存 ShadowRoot へ <style> が1つ注入されていません');
  }
  // 同一 ShadowRoot に対して再度 attachShadow が返しても重複しないこと
  const el = new MockElement();
  el.attachShadow({ mode: 'open' });
  if (shadowAppended.length !== 1) {
    errors.push('フォールバック時の ShadowRoot <style> 重複防止が機能していません');
  }
}

try {
  runAdoptedStyleSheetsTest();
  runStyleFallbackTest();
} catch (error) {
  errors.push('ランタイムテスト例外: ' + error.message);
}

if (errors.length) {
  console.error('global-font-changer: FAIL');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log('global-font-changer: OK (version ' + version + ')');
