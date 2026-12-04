// Gemini の Chat/Task トグルを模した fixture で、ユーザースクリプトの UI 動作を検証する。
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { firefox } = require('playwright');

const root = path.resolve(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'gemini-default-task.user.js'), 'utf8');
const fixture = path.join(root, 'tests/fixtures/gemini-chat-task.html');

(async () => {
  // 新規チャット判定（/app）を通すため、file:// ではなく HTTP で配信する
  const server = http.createServer((req, res) => {
    if ((req.url || '').split('?')[0] !== '/app') {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(fixture));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/app`);

  const before = await page.evaluate(() => ({
    chat: document.querySelector('#chat').getAttribute('aria-pressed'),
    task: document.querySelector('#task').getAttribute('aria-pressed'),
  }));

  await page.addScriptTag({ content: script });
  // スクリプトは 150ms 間隔で再試行するため、固定 sleep ではなく状態を待つ。
  await page.waitForFunction(
    () => document.querySelector('#task').getAttribute('aria-pressed') === 'true',
    null,
    { timeout: 8000 }
  );

  const after = await page.evaluate(() => ({
    chat: document.querySelector('#chat').getAttribute('aria-pressed'),
    task: document.querySelector('#task').getAttribute('aria-pressed'),
  }));

  await browser.close();
  server.close();

  const errors = [];
  if (before.chat !== 'true') errors.push('fixture の初期状態が Chat ではない');
  if (after.task !== 'true') errors.push('Task が選択されていない');
  if (after.chat !== 'false') errors.push('Chat が解除されていない');

  if (errors.length) {
    console.error('gemini-default-task ui: FAIL');
    for (const e of errors) console.error(' - ' + e);
    process.exit(1);
  }
  console.log('gemini-default-task ui: OK');
})().catch((error) => {
  console.error('gemini-default-task ui: ERROR', error.message);
  process.exit(1);
});
