import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scriptPath = join(root, 'gemini-safe-auto-approve.user.js');
const code = await readFile(scriptPath, 'utf8');

const sandbox = {
  __GEMINI_SAFE_AUTO_APPROVE_TEST__: true,
  console,
  globalThis: null,
};
sandbox.globalThis = sandbox;
vm.runInNewContext(code, sandbox, { filename: scriptPath });

const api = sandbox.__geminiSafeAutoApprove;
assert.ok(api && typeof api.isConfirmationCardText === 'function', 'test hook exported');

assert.equal(
  api.isConfirmationCardText('この操作を続行してもよろしいですか？ コマンド実行 This action has been flagged as potentially unsafe.'),
  true,
  'Japanese + English confirmation card must match'
);
assert.equal(
  api.isConfirmationCardText('リスクを確認 許可しない 許可する'),
  true,
  'Risk check marker must match'
);
assert.equal(
  api.isConfirmationCardText('通常のチャット応答テキストです。送信 キャンセル'),
  false,
  'Normal UI text without confirmation markers must not match'
);

assert.equal(api.ALLOW_LABEL.test(api.norm(' 許可する ')), true);
assert.equal(api.ALLOW_LABEL.test(api.norm('Allow')), true);
assert.equal(api.ALLOW_LABEL.test(api.norm('送信')), false);
assert.equal(api.DENY_LABEL.test(api.norm('許可しない')), true);

console.log('PASS: check-gemini-safe-auto-approve (7 assertions)');
