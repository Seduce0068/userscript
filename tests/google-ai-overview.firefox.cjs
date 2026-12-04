// Google AI Overview hider を Firefox（Playwright）で検証する。
// 実サイトではなくローカル fixture を使い、CSS とスキャナの両方を確認する。
const fs = require('node:fs');
const path = require('node:path');
const { firefox } = require('playwright');

const root = path.resolve(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'google-hide-ai-overview.user.js'), 'utf8');
const fixture = path.join(root, 'tests/fixtures/google-ai-overview.html');

const visible = async (page, selector) => {
  const el = await page.$(selector);
  if (!el) return false;
  return el.isVisible();
};

(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto('file://' + fixture);
  await page.addScriptTag({ content: script });
  // CSS 挿入とスキャン完了（対象が非表示になった状態）を待つ。
  await page.waitForFunction(() => {
    const target = document.querySelector('#m-x-content');
    return Boolean(target) && getComputedStyle(target).display === 'none';
  }, null, { timeout: 8000 });

  const errors = [];

  // CSS 経由
  if (await visible(page, '#m-x-content')) errors.push('#m-x-content が表示されている');
  if (await visible(page, '[data-hveid="CAE"]')) errors.push('CSS 対象のブロックが表示されている');
  if (await visible(page, '#aio-wrap')) errors.push('AI 概要の外枠が表示されている');
  if (await visible(page, '#aio-more')) errors.push('AI 概要の「もっと見る」が表示されている');

  // スキャナ経由
  if (await visible(page, '#scanner-case')) errors.push('#scanner-case が表示されている');
  if (await visible(page, '#mobile-aio')) errors.push('#mobile-aio が表示されている');
  if (await visible(page, '#mobile-more')) errors.push('#mobile-more が表示されている');

  // ナビゲーションの「もっと見る」は残す
  if (!(await visible(page, '#nav-more'))) errors.push('#nav-more が消えている（過剰に隠している）');

  // 通常結果は残る
  if (!(await visible(page, '#organic-1'))) errors.push('#organic-1 が消えている');
  if (!(await visible(page, '#organic-2'))) errors.push('#organic-2 が消えている');
  if (!(await visible(page, '#organic-3'))) errors.push('#organic-3 が消えている（過剰に隠している）');

  await browser.close();

  if (errors.length) {
    console.error('google-ai-overview firefox: FAIL');
    for (const e of errors) console.error(' - ' + e);
    process.exit(1);
  }
  console.log('google-ai-overview firefox: OK');
})().catch((error) => {
  console.error('google-ai-overview firefox: ERROR', error.message);
  process.exit(1);
});
