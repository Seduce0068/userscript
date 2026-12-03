import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'gemini-default-task.user.js');
const text = fs.readFileSync(file, 'utf8');
const errors = [];

const headerMatch = text.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
if (!headerMatch) errors.push('メタデータブロックがありません');
const header = headerMatch ? headerMatch[1] : '';
const meta = {};
for (const line of header.split('\n')) {
  const match = line.match(/^\/\/\s+@([a-zA-Z-]+)\s+(.+)$/);
  if (!match) continue;
  if (!meta[match[1]]) meta[match[1]] = [];
  meta[match[1]].push(match[2].trim());
}

for (const key of ['name', 'namespace', 'version', 'match', 'grant', 'run-at']) {
  if (!meta[key]) errors.push('@' + key + ' がありません');
}

const version = (meta.version || [])[0] || '';
if (!/^\d+\.\d+\.\d+$/.test(version)) errors.push('@version が semver ではありません: ' + version);

const grants = (meta.grant || []).map((v) => v.trim());
if (!grants.includes('none')) errors.push('@grant none がありません');
for (const grant of grants) {
  if (grant !== 'none') errors.push('@grant none 以外が残っています: ' + grant);
}

const match = (meta.match || []).join(' ');
if (!match.includes('https://gemini.google.com/')) errors.push('@match が gemini.google.com ではありません');

for (const key of ['updateURL', 'downloadURL']) {
  const url = (meta[key] || [])[0] || '';
  if (!url.includes('raw/master/gemini-default-task.user.js')) {
    errors.push('@' + key + ' が raw/master を指していません: ' + url);
  }
}

// 構文検証（ユーザースクリプトの IIFE を評価せずコンパイルのみ）
try {
  new vm.Script(text, { filename: file });
} catch (error) {
  errors.push('構文エラー: ' + error.message);
}

for (const needle of ['TASK_LABEL', 'CHAT_LABEL', 'MutationObserver', 'aria-pressed', 'gem-segmented-button']) {
  if (!text.includes(needle)) errors.push('必須の実装がありません: ' + needle);
}

if (errors.length) {
  console.error('gemini-default-task: FAIL');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log('gemini-default-task: OK (version ' + version + ')');
