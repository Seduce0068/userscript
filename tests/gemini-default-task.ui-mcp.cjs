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

function resolveFirefoxPath() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const localDownload = path.join(os.homedir(), 'downloads', 'firefox', 'firefox');
  if (fs.existsSync(localDownload)) return localDownload;
  // システムに Firefox が入っている場合は @mozilla/firefox-mcp の自動検出に任せる
  for (const candidate of ['/usr/bin/firefox', '/usr/local/bin/firefox']) {
    if (fs.existsSync(candidate)) return null;
  }
  // システムに見つからない環境では Playwright の Firefox をフォールバックにする
  try {
    const { firefox } = require('playwright');
    const pwPath = firefox.executablePath();
    if (pwPath && fs.existsSync(pwPath)) return pwPath;
  } catch {
    // playwright が読み込めない場合は自動検出に任せる
  }
  return null;
}

const firefoxPath = resolveFirefoxPath();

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

const mcpArgs = ['-y', '@mozilla/firefox-mcp@latest', '--headless', '--viewport', '1280x720'];
if (firefoxPath) {
  mcpArgs.push('--firefox-path', firefoxPath);
}

const mcp = spawn('npx', mcpArgs, { stdio: ['pipe', 'pipe', 'pipe'] });

let buffer = '';
let stderrLog = '';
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

mcp.stderr.on('data', (chunk) => {
  stderrLog = (stderrLog + chunk.toString()).slice(-4000);
});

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
  if (msg.result && msg.result.isError) {
    throw new Error(text || 'MCP tool error');
  }
  const match = text.match(/```json\n([\s\S]*?)\n```/);
  if (match) return JSON.parse(match[1]);
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // fall through
    }
  }
  return text;
};

const callTool = async (name, args) =>
  parseToolText(await request('tools/call', { name, arguments: args }));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollState(stateFn, ready, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 8000);
  let value = null;
  for (;;) {
    value = await callTool('evaluate_script', { function: stateFn });
    if (ready(value) || Date.now() > deadline) return value;
    await wait(100);
  }
}

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'userscript-ui-test', version: '0' },
  });
  if (init.error) throw new Error(init.error.message);
  notify('notifications/initialized', {});

  await callTool('new_page', {
    url: `http://127.0.0.1:${port}/app`,
    wait: 'complete',
  });

  const state = `() => ({
    chat: document.querySelector('#chat').getAttribute('aria-pressed'),
    task: document.querySelector('#task').getAttribute('aria-pressed'),
  })`;
  const before = await callTool('evaluate_script', { function: state });

  const inject = `() => {
    const s = document.createElement('script');
    s.textContent = ${JSON.stringify(script)};
    document.documentElement.appendChild(s);
    return true;
  }`;
  await callTool('evaluate_script', { function: inject });

  // ユーザースクリプトは 150ms 間隔で切り替えを再試行する。固定 sleep ではなく状態を待つ。
  const after = await pollState(state, (value) => value && value.task === 'true', 8000);

  await request('tools/call', { name: 'close_firefox_session', arguments: {} }).catch(() => {});

  const errors = [];
  if (!before || before.chat !== 'true') errors.push('初期状態が Chat ではない');
  if (!after || after.task !== 'true') errors.push('Task が選択されていない');
  if (!after || after.chat !== 'false') errors.push('Chat が解除されていない');

  if (errors.length) {
    console.error('gemini-default-task ui-mcp: FAIL');
    for (const e of errors) console.error(' - ' + e);
    console.error('  before:', JSON.stringify(before));
    console.error('  after:', JSON.stringify(after));
    process.exitCode = 1;
  } else {
    console.log('gemini-default-task ui-mcp: OK');
  }
})()
  .catch((error) => {
    console.error('gemini-default-task ui-mcp: ERROR', error.message);
    if (stderrLog.trim()) {
      console.error('--- firefox-mcp stderr ---\n' + stderrLog.trim());
    }
    process.exitCode = 1;
  })
  .finally(() => {
    mcp.kill('SIGTERM');
    server.close();
  });
