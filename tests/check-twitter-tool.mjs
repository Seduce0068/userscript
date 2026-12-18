import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'twitterTool.js');
const text = fs.readFileSync(file, 'utf8');
const errors = [];

const headerMatch = text.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
if (!headerMatch) {
    errors.push('メタデータブロックがありません');
}
const header = headerMatch ? headerMatch[1] : '';
const meta = {};
for (const line of header.split('\n')) {
    const match = line.match(/^\/\/\s+@([a-zA-Z-]+)\s+(.+)$/);
    if (!match) continue;
    if (!meta[match[1]]) meta[match[1]] = [];
    meta[match[1]].push(match[2].trim());
}

for (const key of ['name', 'namespace', 'version', 'match', 'grant', 'run-at', 'updateURL', 'downloadURL']) {
    if (!meta[key]) errors.push('@' + key + ' がありません');
}

const version = (meta.version || [])[0] || '';
if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) {
    errors.push('@version が不正です: ' + version);
}

const grants = (meta.grant || []).map((v) => v.trim());
if (!grants.includes('none') || grants.length !== 1) {
    errors.push('@grant は none のみである必要があります: ' + grants.join(', '));
}

for (const key of ['updateURL', 'downloadURL']) {
    const url = (meta[key] || [])[0] || '';
    if (!url.includes('raw/master/twitterTool.js')) {
        errors.push('@' + key + ' が raw/master/twitterTool.js を指していません: ' + url);
    }
}

if (!/['"]use strict['"]/.test(text)) {
    errors.push('use strict がありません');
}

try {
    new vm.Script(text, { filename: file });
} catch (error) {
    errors.push('構文検証に失敗しました: ' + error.message);
}

for (const pattern of [
    /\beval\s*\(/,
    /new\s+Function\s*\(/,
    /document\.write\s*\(/,
    /\.innerHTML\s*=/,
    /\.outerHTML\s*=/,
    /insertAdjacentHTML\s*\(/,
    /window\.open\s*\(/,
]) {
    if (pattern.test(text)) {
        errors.push('禁止パターンを検出しました: ' + pattern);
    }
}

if (errors.length) {
    console.error('twitter-tool check failed:');
    for (const error of errors) console.error('- ' + error);
    process.exit(1);
}

// Runtime unit test with mocked DOM & configured mute rules
function makeMockElement({ testId = '', attrs = {}, textContent = '', links = [], parent = null } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    if (testId) attrMap.set('data-testid', testId);
    const el = {
        style: { display: '' },
        textContent,
        parent,
        getAttribute(name) {
            return attrMap.has(name) ? attrMap.get(name) : null;
        },
        setAttribute(name, value) {
            attrMap.set(name, String(value));
        },
        hasAttribute(name) {
            return attrMap.has(name);
        },
        removeAttribute(name) {
            attrMap.delete(name);
        },
        matches(selector) {
            return selector.split(',').some((part) => {
                const s = part.trim();
                if (s === '[data-testid="cellInnerDiv"]') return attrMap.get('data-testid') === 'cellInnerDiv';
                if (s === 'article[data-testid="tweet"]') return attrMap.get('data-testid') === 'tweet';
                return false;
            });
        },
        closest(selector) {
            let cur = this;
            while (cur) {
                if (cur.matches(selector)) return cur;
                cur = cur.parent;
            }
            return null;
        },
        querySelector(selector) {
            if (selector === 'article[data-testid="tweet"]') {
                return this.tweetChild || null;
            }
            if (selector === 'a[href*="/status/"]') {
                return links.find((l) => (l.getAttribute('href') || '').includes('/status/')) || null;
            }
            return null;
        },
        querySelectorAll(selector) {
            if (selector === 'a[href^="/"][role="link"]') {
                return links.filter((l) => (l.getAttribute('href') || '').startsWith('/') && l.getAttribute('role') === 'link');
            }
            return [];
        },
    };
    return el;
}

const patchedText = text
    .replace(/const MUTED_ACCOUNTS = \[[\s\S]*?\];/, "const MUTED_ACCOUNTS = ['@SpamBot', '  AnnoyingUser  '];")
    .replace(/const MUTED_WORDS = \[[\s\S]*?\];/, "const MUTED_WORDS = ['プロモーション', 'Giveaway'];");

const cellMutedAccount = makeMockElement({
    testId: 'cellInnerDiv',
    textContent: 'Hello world',
    links: [
        makeMockElement({ attrs: { href: '/spambot', role: 'link' } }),
        makeMockElement({ attrs: { href: '/spambot/status/1001?s=20' } }),
    ],
});
cellMutedAccount.tweetChild = makeMockElement({
    testId: 'tweet',
    textContent: 'Hello world',
    links: [makeMockElement({ attrs: { href: '/spambot/status/1001?s=20' } })],
    parent: cellMutedAccount,
});

const cellMutedWord = makeMockElement({
    testId: 'cellInnerDiv',
    textContent: 'Big GIVEAWAY today!',
    links: [
        makeMockElement({ attrs: { href: '/normaluser', role: 'link' } }),
        makeMockElement({ attrs: { href: '/normaluser/status/1002' } }),
    ],
});
cellMutedWord.tweetChild = makeMockElement({
    testId: 'tweet',
    textContent: 'Big GIVEAWAY today!',
    links: [makeMockElement({ attrs: { href: '/normaluser/status/1002' } })],
    parent: cellMutedWord,
});

const cellClean = makeMockElement({
    testId: 'cellInnerDiv',
    textContent: 'Normal post content',
    links: [
        makeMockElement({ attrs: { href: '/normaluser', role: 'link' } }),
        makeMockElement({ attrs: { href: '/normaluser/status/1003' } }),
    ],
});
cellClean.tweetChild = makeMockElement({
    testId: 'tweet',
    textContent: 'Normal post content',
    links: [makeMockElement({ attrs: { href: '/normaluser/status/1003' } })],
    parent: cellClean,
});

let observerObserved = false;
class MockMutationObserver {
    constructor(cb) {
        this.cb = cb;
    }
    observe() {
        observerObserved = true;
    }
}

const sandbox = {
    Element: class MockElement {},
    MutationObserver: MockMutationObserver,
    location: { href: 'https://x.com/home' },
    document: {
        readyState: 'complete',
        body: {},
        querySelectorAll() {
            return [cellMutedAccount, cellMutedWord, cellClean];
        },
    },
    window: {
        addEventListener() {},
    },
    setTimeout,
    clearTimeout,
    console,
};

vm.runInNewContext(patchedText, sandbox, { filename: 'twitterTool.test.js' });

assert.equal(observerObserved, true, 'MutationObserver should start when rules exist');
assert.equal(cellMutedAccount.style.display, 'none', 'Muted account post should be hidden');
assert.equal(cellMutedAccount.getAttribute('data-muted-hidden'), 'true');
assert.equal(cellMutedWord.style.display, 'none', 'Muted word post should be hidden');
assert.equal(cellMutedWord.getAttribute('data-muted-hidden'), 'true');
assert.equal(cellClean.style.display, '', 'Clean post should remain visible');
assert.equal(cellClean.getAttribute('data-muted-hidden'), null);

console.log('twitter-tool: OK (version ' + version + ')');
