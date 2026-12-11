// 実 Gemini（ログイン済みプロファイル）で Task へ切り替わることを確認する。
// CI では実行しない。GEMINI_PROFILE_PATH に firefox-mcp 用プロファイルを指定して使う。
//
//   GEMINI_PROFILE_PATH=/path/to/profile npm run test:gemini-live
//
// Gemini は Trusted Types を有効にしているため、<script> 注入はブロックされる。
// ここではユーザースクリプト本体を evaluate_script で直接実行する（Violentmonkey の
// 実行経路とは別だが、ロジックの実地検証には十分）。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const profile = process.env.GEMINI_PROFILE_PATH;
if (!profile) {
  console.log('gemini-default-task live: SKIP (GEMINI_PROFILE_PATH 未設定)');
  process.exit(0);
}

const root = path.resolve(__dirname, '..');
const raw = fs.readFileSync(path.join(root, 'gemini-default-task.user.js'), 'utf8');
const body = raw.replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '');
const firefoxPath = process.env.FIREFOX_BIN || path.join(os.homedir(), 'downloads', 'firefox', 'firefox');

const mcp = spawn(
  'npx',
  [
    '-y',
    '@mozilla/firefox-mcp@latest',
    '--headless',
    '--viewport',
    '1280x900',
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
  const pick = (label) => [...document.querySelectorAll('button')].find((b) => norm(b.textContent) === label);
  const info = (b) => b ? b.getAttribute('aria-pressed') : null;
  return {
    url: location.href,
    chat: info(pick('Chat')),
    task: info(pick('Task')),
    loggedOut: [...document.querySelectorAll('button,a')].some((e) => e.textContent.trim() === 'ログイン'),
  };
}`;

(async () => {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'gemini-default-task-live', version: '0' },
  });
  if (init.error) throw new Error(init.error.message);
  notify('notifications/initialized', {});

  await call('new_page', { url: 'https://gemini.google.com/app', wait: 'complete' });

  const before = await pollState(stateFn, (value) => value.loggedOut || value.chat === 'true', 30000);
  if (before.loggedOut) {
    throw new Error('プロファイルがログインしていない（GEMINI_PROFILE_PATH を確認）');
  }
  if (before.chat !== 'true') {
    throw new Error('初期状態が Chat ではない: ' + JSON.stringify(before));
  }

  await call('evaluate_script', { function: `() => {\n${body}\n}` });
  const after = await pollState(stateFn, (value) => value.task === 'true' && value.chat === 'false', 15000);
  await call('close_firefox_session', {}).catch(() => {});

  if (after.task !== 'true' || after.chat !== 'false') {
    throw new Error('Task に切り替わっていない: ' + JSON.stringify(after));
  }
  console.log('gemini-default-task live: OK');
})()
  .catch((error) => {
    console.error('gemini-default-task live: FAIL', error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    mcp.kill('SIGTERM');
  });
