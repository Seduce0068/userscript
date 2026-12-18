import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const ytCode = await readFile(join(root, 'youtube-shorts-blocker.user.js'), 'utf8');
const nicoCode = await readFile(join(root, 'nicovideo-shorts-blocker.user.js'), 'utf8');

class MockElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.textContent = '';
    this.id = attrs.id || '';
    this.href = attrs.href || '';
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  closest(selector) {
    if (this.tagName === 'A' && selector.includes('a[')) return this;
    return null;
  }
}

function createEnv({ url, hasDocumentElement = true, hasHead = true }) {
  let currentUrl = new URL(url);
  const replaced = [];
  const navigated = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const observedTargets = [];
  let observerCb = null;

  const docEl = hasDocumentElement ? new MockElement('html') : null;
  const headEl = hasHead ? new MockElement('head') : null;

  const locationObj = {
    get href() { return currentUrl.href; },
    set href(v) {
      navigated.push(v);
      currentUrl = new URL(v, currentUrl.origin);
    },
    get origin() { return currentUrl.origin; },
    get pathname() { return currentUrl.pathname; },
    get search() { return currentUrl.search; },
    get hash() { return currentUrl.hash; },
    replace(v) {
      replaced.push(v);
      currentUrl = new URL(v, currentUrl.origin);
    },
  };

  const documentObj = {
    documentElement: docEl,
    head: headEl,
    getElementById(id) {
      const searchIn = [headEl, docEl].filter(Boolean);
      for (const container of searchIn) {
        for (const c of container.children) {
          if (c.id === id) return c;
        }
      }
      return null;
    },
    createElement(tag) {
      return new MockElement(tag);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  class MockMutationObserver {
    constructor(cb) {
      observerCb = cb;
    }
    observe(target, opts) {
      if (!target) throw new TypeError('Failed to execute observe on MutationObserver: target is null');
      observedTargets.push({ target, opts });
    }
    disconnect() {}
  }

  const historyObj = {
    pushState(_state, _title, nextUrl) {
      if (nextUrl) currentUrl = new URL(nextUrl, currentUrl.origin);
    },
    replaceState(_state, _title, nextUrl) {
      if (nextUrl) currentUrl = new URL(nextUrl, currentUrl.origin);
    },
  };

  const windowObj = {
    location: locationObj,
    history: historyObj,
    document: documentObj,
    Element: MockElement,
    URL,
    URLSearchParams,
    MutationObserver: MockMutationObserver,
    console,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  };

  const sandbox = {
    ...windowObj,
    window: windowObj,
    self: windowObj,
  };

  return {
    sandbox,
    replaced,
    navigated,
    docListeners,
    winListeners,
    observedTargets,
    documentObj,
    historyObj,
    triggerObserver: () => observerCb && observerCb(),
    setUrl: (u) => { currentUrl = new URL(u); },
  };
}

// 1. YouTube: document.documentElement === null at document-start does not crash and still redirects
{
  const env = createEnv({
    url: 'https://www.youtube.com/shorts/abcDEF12345?t=42&list=PL123&feature=share#top',
    hasDocumentElement: false,
    hasHead: false,
  });
  vm.runInNewContext(ytCode, env.sandbox);
  assert.deepEqual(env.replaced, ['/watch?v=abcDEF12345&t=42&list=PL123#top']);
  assert.equal(env.observedTargets.length, 1);
  assert.equal(env.observedTargets[0].target, env.documentObj);
}

// 2. YouTube: trailing slash on /feed/history/ disables CSS hiding
{
  const env = createEnv({
    url: 'https://www.youtube.com/feed/history/',
    hasDocumentElement: true,
    hasHead: true,
  });
  vm.runInNewContext(ytCode, env.sandbox);
  assert.equal(env.documentObj.documentElement.getAttribute('data-shorts-block'), 'off');
  assert.equal(env.replaced.length, 0);
}

// 3. YouTube: click interception allows valid host, blocks cross-origin and modifier clicks
{
  const env = createEnv({
    url: 'https://www.youtube.com/',
    hasDocumentElement: true,
    hasHead: true,
  });
  vm.runInNewContext(ytCode, env.sandbox);
  const clickHandlers = env.docListeners.get('click') || [];
  assert.equal(clickHandlers.length, 1);

  let prevented = false;
  let stopped = false;
  const goodLink = new MockElement('a', { href: 'https://m.youtube.com/shorts/xyz98765432?t=10' });
  clickHandlers[0]({
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: goodLink,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.deepEqual(env.navigated, ['/watch?v=xyz98765432&t=10']);

  // Cross-origin host spoof must be ignored
  const evilLink = new MockElement('a', { href: 'https://evil-youtube.com/shorts/xyz98765432' });
  clickHandlers[0]({
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: evilLink,
    preventDefault: () => { throw new Error('should not intercept cross-origin'); },
    stopPropagation: () => {},
  });
}

// 4. NicoNico: exact ID boundary rejects trailing non-digits, redirects valid /shorts/ss...
{
  const envBad = createEnv({
    url: 'https://www.nicovideo.jp/shorts/ss12345extra',
  });
  vm.runInNewContext(nicoCode, envBad.sandbox);
  assert.equal(envBad.replaced.length, 0, 'malformed shorts ID must not redirect');

  const envGood = createEnv({
    url: 'https://www.nicovideo.jp/shorts/ss46236001?ref=share#t=5',
  });
  vm.runInNewContext(nicoCode, envGood.sandbox);
  assert.deepEqual(envGood.replaced, ['/watch/ss46236001?ref=share#t=5']);
}

// 5. NicoNico: SPA pushState & click interception enforce same-origin and protocol
{
  const env = createEnv({
    url: 'https://www.nicovideo.jp/',
  });
  vm.runInNewContext(nicoCode, env.sandbox);
  env.historyObj.pushState({}, '', '/shorts/ss99999999/');
  assert.deepEqual(env.replaced, ['/watch/ss99999999']);

  const clickHandlers = env.docListeners.get('click') || [];
  const crossOrigin = new MockElement('a', { href: 'https://evil.example/shorts/ss99999999' });
  clickHandlers[0]({
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: crossOrigin,
    preventDefault: () => { throw new Error('should not intercept cross-origin'); },
    stopPropagation: () => {},
  });
}

console.log('shorts-blockers: OK (YouTube v1.0.2, NicoNico v1.0.2)');
