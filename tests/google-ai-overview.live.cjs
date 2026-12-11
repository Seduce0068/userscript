// 実 Google 検索（ログイン済みプロファイル）で AI 概要と「もっと見る」が消えることを確認する。
// CI では実行しない。GOOGLE_PROFILE_PATH に firefox-mcp 用プロファイルを指定して使う。
//
//   GOOGLE_PROFILE_PATH=/path/to/profile npm run test:google-live
//
// Gemini と同様、Trusted Types のため <script> 注入は使わず、ユーザースクリプト本体を
// evaluate_script で実行する（Violentmonkey の実行経路とは別だが、DOM ロジックの実地検証）。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const profile = process.env.GOOGLE_PROFILE_PATH;
if (!profile) {
  console.log('google-ai-overview live: SKIP (GOOGLE_PROFILE_PATH 未設定)');
  process.exit(0);
}

const root = path.resolve(__dirname, '..');
const raw = fs.readFileSync(path.join(root, 'google-hide-ai-overview.user.js'), 'utf8');
const body = raw.replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '');
const firefoxPath = process.env.FIREFOX_BIN || path.join(os.homedir(), 'downloads', 'firefox', 'firefox');

const mcp = spawn(
  'npx',
  [
    '-y',
    '@mozilla/firefox-mcp@latest',
    '--headless',
    '--viewport',
    '1280x1000',
    '--firefox-path',
    firefoxPath,
    '--profilePath',
    profile,
  ],
  { stdio: ['pipe', 'pipe', 'pipe'] },
);

let buffer = '';
const pending = new Map();
let nextId = 1;

mcp.stdout.on('data', (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});
mcp.stderr.on('data', () => {});

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('timeout: ' + method));
    }, 180000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
function notify(method, params) {
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}
function parse(msg) {
  if (msg.error) throw new Error(msg.error.message);
  const content = msg.result && msg.result.content;
  const text = Array.isArray(content) ? content.map((c) => c.text || '').join('\n') : '';
  const match = text.match(/```json\n([\s\S]*?)\n```/);
  if (match) {
    try {
      return JSON.parse(match[1]);
    } catch {
      return match[1];
    }
  }
  return text;
}
const call = async (name, args) => parse(await request('tools/call', { name, arguments: args }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollState(stateFn, ready, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 15000);
  let value = null;
  for (;;) {
    value = await call('evaluate_script', { function: stateFn });
    if (ready(value) || Date.now() > deadline) return value;
    await wait(500);
  }
}

const stateFn = `() => {
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const vis = (e) => {
    if (!e) return false;
    const r = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && r.height > 0;
  };
  const aio = document.querySelector('#m-x-content');
  const wrap = aio ? (aio.closest('.h7Tj7e') || aio.parentElement) : null;
  const more = [...document.querySelectorAll('a,button,div[role="button"]')]
    .filter((e) => /^(もっと見る|さらに表示)$/.test(norm(e.textContent)) && vis(e))
    .map((e) => ({ text: norm(e.textContent), inNav: !!e.closest('nav,[role="navigation"],header') }));
  return {
    url: location.href,
    captcha: /通常と異なるトラフィック|ロボットではありません/.test(document.body.innerText || ''),
    hasAio: !!aio,
    aioVisible: vis(aio),
    wrapH: wrap ? Math.round(wrap.getBoundingClientRect().height) : null,
    organic: [...document.querySelectorAll('#rso .g, #search a h3')].filter(vis).length,
    more,
    style: !!document.getElementById('hide-ai-overview-style'),
  };
}`;

(async () => {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'google-ai-overview-live', version: '0' },
  });
  if (init.error) throw new Error(init.error.message);
  notify('notifications/initialized', {});

  await call('new_page', { url: 'https://www.google.com/search?q=%E9%A1%9E&hl=ja', wait: 'complete' });

  const before = await pollState(stateFn, (value) => value.captcha || value.hasAio || value.organic > 0, 30000);
  if (before.captcha) {
    console.log('google-ai-overview live: SKIP (Google captcha)');
    await call('close_firefox_session', {}).catch(() => {});
    return;
  }
  if (!before.hasAio) {
    console.log('google-ai-overview live: SKIP (AI 概要が出ないクエリ/配信)');
    await call('close_firefox_session', {}).catch(() => {});
    return;
  }

  await call('evaluate_script', { function: `() => {\n${body}\n}` });
  const after = await pollState(stateFn, (value) => value.aioVisible === false && value.style === true, 15000);
  await call('close_firefox_session', {}).catch(() => {});

  const errors = [];
  if (after.aioVisible !== false) errors.push('AI 概要が表示されている');
  if (after.wrapH !== 0) errors.push('AI 概要の外枠が残っている: ' + after.wrapH);
  if (after.more.some((m) => !m.inNav)) errors.push('AI 概要側の「もっと見る」が残っている');
  if (after.organic < 1) errors.push('通常の検索結果が消えている');
  if (!after.style) errors.push('CSS が挿入されていない');

  if (errors.length) {
    console.error('google-ai-overview live: FAIL');
    for (const e of errors) console.error(' - ' + e);
    process.exitCode = 1;
  } else {
    console.log('google-ai-overview live: OK');
  }
})()
  .catch((error) => {
    console.error('google-ai-overview live: ERROR', error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    mcp.kill('SIGTERM');
  });
