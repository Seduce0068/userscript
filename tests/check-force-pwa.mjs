import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'Force PWA Everywhere.js');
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
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  errors.push('@version が semver ではありません: ' + version);
}

for (const key of ['updateURL', 'downloadURL']) {
  const url = (meta[key] || [])[0] || '';
  if (!url.includes('raw/master/Force%20PWA%20Everywhere.js')) {
    errors.push('@' + key + ' が raw/master を指していません: ' + url);
  }
}

try {
  new vm.Script(text, { filename: file });
} catch (error) {
  errors.push('構文エラー: ' + error.message);
}

if (/link\.href\s*=\s*['"]about:blank['"]/.test(text)) {
  errors.push('既存 manifest link を about:blank へ書き換える処理が残っています');
}

for (const needle of [
  'isErrorPageResponse',
  'needsManifestOverride',
  'replacedForeignLink',
  'originHideKey',
  'userChoice',
  'cspBlocked',
  'use-credentials',
  'resolveSafeIconUrl',
]) {
  if (!text.includes(needle)) errors.push('必須の実装がありません: ' + needle);
}


for (const pattern of [/\beval\s*\(/, /new\s+Function\s*\(/, /document\.write\s*\(/, /\.innerHTML\s*=/]) {
  if (pattern.test(text)) errors.push('禁止パターンを検出しました: ' + pattern);
}

if (errors.length) {
  console.error('force-pwa-everywhere: FAIL');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log('force-pwa-everywhere: OK (version ' + version + ')');
