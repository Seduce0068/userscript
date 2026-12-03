// Gemini の Chat/Task トグルを模した fixture で、ユーザースクリプトの UI 動作を検証する。
const fs = require('node:fs');
const path = require('node:path');
const { firefox } = require('playwright');

const root = path.resolve(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'gemini-default-task.user.js'), 'utf8');
const fixture = path.join(root, 'tests/fixtures/gemini-chat-task.html');

(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto('file://' + fixture);

  const before = await page.evaluate(() => ({
    chat: document.querySelector('#chat').getAttribute('aria-selected'),
    task: document.querySelector('#task').getAttribute('aria-selected'),
  }));

  await page.addScriptTag({ content: script });
  await page.waitForTimeout(400);

  const after = await page.evaluate(() => ({
    chat: document.querySelector('#chat').getAttribute('aria-selected'),
    task: document.querySelector('#task').getAttribute('aria-selected'),
  }));

  await browser.close();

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
