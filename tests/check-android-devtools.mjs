import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'Android DevTools & Hardened Log Export.js');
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
  if (!url.includes('raw/master/Android%20DevTools%20%26%20Hardened%20Log%20Export.js')) {
    errors.push('@' + key + ' が raw/master を指していません: ' + url);
  }
}

try {
  new vm.Script(text, { filename: file });
} catch (error) {
  errors.push('構文エラー: ' + error.message);
}

if (!text.includes('return "' + version + '"')) {
  errors.push('SCRIPT_VERSION フォールバックが @version (' + version + ') と一致しません');
}

for (const needle of [
  'dhle-ui-host',
  'attachShadow',
  'collectNavigationInfo',
  'responseStatus',
  'collectHttpResourceFailures',
  'securitypolicyviolation',
  'collectPwaSnapshot',
  'collectBodyExcerpt',
  'fetchServiceWorkerRegistrations',
]) {
  if (!text.includes(needle)) errors.push('必須の実装がありません: ' + needle);
}

const re1Match = text.match(/const FRAME_RE_1 = (\/.+\/);/);
const re2Match = text.match(/const FRAME_RE_2 = (\/.+\/);/);
const re3Match = text.match(/const FRAME_RE_3 = (\/.+\/);/);
if (!re1Match || !re2Match || !re3Match) {
  errors.push('スタックフレーム正規表現が見つかりません');
} else {
  const re1 = vm.runInNewContext(re1Match[1]);
  const re2 = vm.runInNewContext(re2Match[1]);
  const re3 = vm.runInNewContext(re3Match[1]);

  const v8Named = '    at renderJobs (https://app.serpent.pp.ua/jobs/app.js:12:34)'.match(re1);
  if (!v8Named || v8Named[1] !== 'renderJobs' || v8Named[2] !== 'https://app.serpent.pp.ua/jobs/app.js' || v8Named[3] !== '12' || v8Named[4] !== '34') {
    errors.push('FRAME_RE_1 が V8 括弧付きスタックを正しく解析できません: ' + JSON.stringify(v8Named));
  }

  const v8Anon = '    at https://app.serpent.pp.ua/jobs/app.js:56:78'.match(re2);
  if (!v8Anon || v8Anon[1] !== 'https://app.serpent.pp.ua/jobs/app.js' || v8Anon[2] !== '56' || v8Anon[3] !== '78') {
    errors.push('FRAME_RE_2 が V8 無名スタックを正しく解析できません: ' + JSON.stringify(v8Anon));
  }

  const ffNamed = 'handleSubmit@https://app.serpent.pp.ua/jobs/app.js:90:12'.match(re3);
  if (!ffNamed || ffNamed[1] !== 'handleSubmit' || ffNamed[2] !== 'https://app.serpent.pp.ua/jobs/app.js' || ffNamed[3] !== '90' || ffNamed[4] !== '12') {
    errors.push('FRAME_RE_3 が Firefox/Safari 複数文字関数名を正しく解析できません: ' + JSON.stringify(ffNamed));
  }

  const ffAnon = '@https://app.serpent.pp.ua/jobs/app.js:1:2'.match(re3);
  if (!ffAnon || ffAnon[1] !== '' || ffAnon[2] !== 'https://app.serpent.pp.ua/jobs/app.js') {
    errors.push('FRAME_RE_3 が Firefox/Safari 無名スタックを正しく解析できません: ' + JSON.stringify(ffAnon));
  }
}

if (errors.length) {
  console.error('android-devtools: FAIL');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log('android-devtools: OK (version ' + version + ')');
