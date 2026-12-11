// Google AI Overview hider を Firefox DevTools MCP（@mozilla/firefox-mcp）で検証する。
// fixture をローカル HTTP で配信し、ユーザースクリプトを注入して表示状態を確認する。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const fixtureDir = path.join(root, 'tests/fixtures');
const script = fs.readFileSync(path.join(root, 'google-hide-ai-overview.user.js'), 'utf8');
const firefoxPath = process.env.FIREFOX_BIN || path.join(os.homedir(), 'downloads', 'firefox', 'firefox');

const server = http.createServer((req, res) => {
  const name = (req.url || '/').split('?')[0].replace(/^\//, '') || 'google-ai-overview.html';
  const file = path.join(fixtureDir, name);
  if (!file.startsWith(fixtureDir) || !fs.existsSync(file)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript' });
  res.end(fs.readFileSync(file));
});

const mcp = spawn(
  'npx',
  ['-y', '@mozilla/firefox-mcp@latest', '--headless', '--viewport', '1280x720', '--firefox-path', firefoxPath],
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

mcp.stderr.on('data', (c) => fs.appendFileSync('/tmp/opencode/firefox-mcp.err', c));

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

const parseToolText = (msg) => {
  if (msg.error) throw new Error(msg.error.message);
  const content = msg.result && msg.result.content;
  const text = Array.isArray(content) ? content.map((c) => c.text || '').join('\n') : '';
  const match = text.match(/```json\n([\s\S]*?)\n```/);
  return match ? JSON.parse(match[1]) : text;
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollCheck(checkFn, ready, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 8000);
  let value = null;
  for (;;) {
    value = parseToolText(
      await request('tools/call', { name: 'evaluate_script', arguments: { function: checkFn } }),
    );
    if (ready(value) || Date.now() > deadline) return value;
    await wait(100);
  }
}

(async () => {
  await new Promise((resolve) => server.listen(8765, '127.0.0.1', resolve));

  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'userscript-test', version: '0' },
  });
  if (init.error) throw new Error(init.error.message);
  notify('notifications/initialized', {});

  const np = await request('tools/call', {
    name: 'new_page',
    arguments: { url: 'http://127.0.0.1:8765/google-ai-overview.html', wait: 'complete' },
  });

  const inject = `() => {
    const s = document.createElement('script');
    s.textContent = ${JSON.stringify(script)};
    document.documentElement.appendChild(s);
    return true;
  }`;
  await request('tools/call', { name: 'evaluate_script', arguments: { function: inject } });

  const check = `() => {
    const vis = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
    };
    return {
      aioBody: vis('#m-x-content'),
      cssBlock: vis('[data-hveid="CAE"]'),
      aioWrap: vis('#aio-wrap'),
      aioMore: vis('#aio-more'),
      scannerCase: vis('#scanner-case'),
      mobileAio: vis('#mobile-aio'),
      mobileMore: vis('#mobile-more'),
      navMore: vis('#nav-more'),
      organic1: vis('#organic-1'),
      organic2: vis('#organic-2'),
      organic3: vis('#organic-3'),
    };
  }`;
  const result = await pollCheck(check, (value) => value.aioBody === false && value.cssBlock === false, 8000);

  const errors = [];
  if (result.aioBody !== false) errors.push('#m-x-content が表示されている');
  if (result.cssBlock !== false) errors.push('CSS 対象のブロックが表示されている');
  if (result.aioWrap !== false) errors.push('AI 概要の外枠が表示されている');
  if (result.aioMore !== false) errors.push('AI 概要の「もっと見る」が表示されている');
  if (result.scannerCase !== false) errors.push('#scanner-case が表示されている');
  if (result.mobileAio !== false) errors.push('#mobile-aio が表示されている');
  if (result.mobileMore !== false) errors.push('#mobile-more が表示されている');
  if (result.navMore !== true) errors.push('#nav-more が消えている（過剰に隠している）');
  if (result.organic1 !== true) errors.push('#organic-1 が消えている');
  if (result.organic2 !== true) errors.push('#organic-2 が消えている');
  if (result.organic3 !== true) errors.push('#organic-3 が消えている（過剰に隠している）');

  await request('tools/call', { name: 'close_firefox_session', arguments: {} }).catch(() => {});

  if (errors.length) {
    console.error('google-ai-overview firefox-mcp: FAIL');
    for (const e of errors) console.error(' - ' + e);
    process.exitCode = 1;
  } else {
    console.log('google-ai-overview firefox-mcp: OK');
  }
})()
  .catch((error) => {
    console.error('google-ai-overview firefox-mcp: ERROR', error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    mcp.kill('SIGTERM');
    server.close();
  });
