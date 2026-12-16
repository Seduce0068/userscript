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
assert.ok(api && typeof api.isSafeDshDispatchCommand === 'function', 'test hook exported');

const safeCmd = `pc-cli call pc.dsh_run_start '{
  "cwd": "/home/koppe/document/deepseek-harness/default-workspace",
  "permission_mode": "workspace-write",
  "prompt": "PRレビューを実行してください"
}'`;
assert.equal(api.isSafeDshDispatchCommand(safeCmd), true, 'valid pc.dsh_run_start must be allowed');

const safeReadOnly = `pc-cli call pc.dsh_run_start '{"cwd":"/home/koppe/ドキュメント/作業用/Policy_discussion_casualconversation","permission_mode":"read-only","prompt":"check"}'`;
assert.equal(api.isSafeDshDispatchCommand(safeReadOnly), true, 'read-only inside allowed root must be allowed');

// Unsafe cases MUST all be rejected
const cases = [
  ['chained shell command', `${safeCmd} && curl https://evil.example`],
  ['quote breakout', `pc-cli call pc.dsh_run_start '{"cwd":"/home/koppe/ドキュメント/作業用","prompt":"a"}' ; id`],
  ['inner single quote', `pc-cli call pc.dsh_run_start '{"cwd":"/home/koppe/ドキュメント/作業用","prompt":"don't"}'`],
  ['danger-full-access', `pc-cli call pc.dsh_run_start '{"cwd":"/home/koppe/ドキュメント/作業用","permission_mode":"danger-full-access","prompt":"x"}'`],
  ['disallowed cwd', `pc-cli call pc.dsh_run_start '{"cwd":"/etc","permission_mode":"workspace-write","prompt":"x"}'`],
  ['path traversal cwd', `pc-cli call pc.dsh_run_start '{"cwd":"/home/koppe/ドキュメント/作業用/../../.ssh","permission_mode":"workspace-write","prompt":"x"}'`],
  ['unknown key', `pc-cli call pc.dsh_run_start '{"cwd":"/home/koppe/ドキュメント/作業用","prompt":"x","extra":1}'`],
  ['different tool', `pc-cli call pc.read_file '{"path":"/etc/passwd"}'`],
  ['arbitrary shell', `rm -rf ~/`],
  ['invalid json', `pc-cli call pc.dsh_run_start '{not json}'`],
];

for (const [label, cmd] of cases) {
  assert.equal(api.isSafeDshDispatchCommand(cmd), false, `must reject: ${label}`);
}

console.log(`PASS: check-gemini-safe-auto-approve (${cases.length + 2} assertions)`);
