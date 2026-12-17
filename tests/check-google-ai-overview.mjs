import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'google-hide-ai-overview.user.js');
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
if (!match.includes('google.com/search')) errors.push('@match が google.com/search ではありません');

for (const key of ['updateURL', 'downloadURL']) {
  const url = (meta[key] || [])[0] || '';
  if (!url.includes('raw/master/google-hide-ai-overview.user.js')) {
    errors.push('@' + key + ' が raw/master を指していません: ' + url);
  }
}

try {
  new vm.Script(text, { filename: file });
} catch (error) {
  errors.push('構文エラー: ' + error.message);
}

for (const needle of [
  'data-attrid="AIOverview"',
  'data-hveid',
  'AI_OVERVIEW_PATTERNS',
  'MutationObserver',
  'AI による概要',
]) {
  if (!text.includes(needle)) errors.push('必須の実装がありません: ' + needle);
}


const prefilterMatch = text.match(/if \(!(\/[^/]+\/i)\.test\(text\)\) continue;/);
if (!prefilterMatch) {
  errors.push('findTextMarkers の事前フィルタが見つかりません');
} else {
  const prefilter = vm.runInNewContext(prefilterMatch[1]);
  for (const sample of ['AI による概要', 'AI Overview', 'KI-Übersicht', 'Aperçu IA', 'Vista general de IA', 'Panoramica IA', 'Resumen con IA']) {
    if (!prefilter.test(sample)) errors.push('事前フィルタが対象ロケールを取りこぼします: ' + sample);
  }
}

if (errors.length) {
  console.error('google-hide-ai-overview: FAIL');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log('google-hide-ai-overview: OK (version ' + version + ')');
