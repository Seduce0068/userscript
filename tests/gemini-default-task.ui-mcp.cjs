// Gemini の Chat/Task トグルを模した fixture で、UI 動作を Firefox DevTools MCP で検証する。
// ログインは不要。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const fixtureDir = path.join(root, 'tests/fixtures');
const script = fs.readFileSync(path.join(root, 'gemini-default-task.user.js'), 'utf8');
const firefoxPath = process.env.FIREFOX_BIN || path.join(os.homedir(), 'downloads', 'firefox', 'firefox');

const server = http.createServer((req, res) => {
  const pathname = (req.url || '/').split('?')[0];
  // 新規チャット判定（/app）を通す
  const name = pathname === '/app' ? 'gemini-chat-task.html' : pathname.replace(/^\//, '');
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

const parseToolText = (msg) => {
  if (msg.error) throw new Error(msg.error.message);
  const content = msg.result && msg.result.content;
  const text = Array.isArray(content) ? content.map((c) => c.text || '').join('\n') : '';
  const match = text.match(/```json\n([\s\S]*?)\n```/);
  return match ? JSON.parse(match[1]) : text;
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollState(stateFn, ready, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 8000);
  let value = null;
  for (;;) {
    value = parseToolText(
      await request('tools/call', { name: 'evaluate_script', arguments: { function: stateFn } }),
    );
    if (ready(value) || Date.now() > deadline) return value;
    await wait(100);
  }
}

(async () => {
  await new Promise((resolve) => server.listen(8766, '127.0.0.1', resolve));

  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'userscript-ui-test', version: '0' },
  });
  if (init.error) throw new Error(init.error.message);
  notify('notifications/initialized', {});

  await request('tools/call', {
    name: 'new_page',
    arguments: { url: 'http://127.0.0.1:8766/app', wait: 'complete' },
  });

  const state = `() => ({
    chat: document.querySelector('#chat').getAttribute('aria-pressed'),
    task: document.querySelector('#task').getAttribute('aria-pressed'),
  })`;
  const before = parseToolText(
    await request('tools/call', { name: 'evaluate_script', arguments: { function: state } }),
  );

  const inject = `() => {
    const s = document.createElement('script');
    s.textContent = ${JSON.stringify(script)};
    document.documentElement.appendChild(s);
    return true;
  }`;
  await request('tools/call', { name: 'evaluate_script', arguments: { function: inject } });

  // ユーザースクリプトは 150ms 間隔で切り替えを再試行する。固定 sleep ではなく状態を待つ。
  const after = await pollState(state, (value) => value.task === 'true', 8000);

  await request('tools/call', { name: 'close_firefox_session', arguments: {} }).catch(() => {});

  const errors = [];
  if (before.chat !== 'true') errors.push('初期状態が Chat ではない');
  if (after.task !== 'true') errors.push('Task が選択されていない');
  if (after.chat !== 'false') errors.push('Chat が解除されていない');

  if (errors.length) {
    console.error('gemini-default-task ui-mcp: FAIL');
    for (const e of errors) console.error(' - ' + e);
    process.exitCode = 1;
  } else {
    console.log('gemini-default-task ui-mcp: OK');
  }
})()
  .catch((error) => {
    console.error('gemini-default-task ui-mcp: ERROR', error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    mcp.kill('SIGTERM');
    server.close();
  });
