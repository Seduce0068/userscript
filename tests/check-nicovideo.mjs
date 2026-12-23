import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'nicovideo-mobile-ui.js');
const text = fs.readFileSync(file, 'utf8');
const errors = [];

const headerMatch = text.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
if (!headerMatch) {
    errors.push('メタデータブロックがありません');
}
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

const grants = (meta.grant || []).map((value) => value.trim());
if (!grants.includes('none')) {
    errors.push('@grant none がありません');
}
for (const grant of grants) {
    if (grant !== 'none') errors.push('@grant none 以外が残っています: ' + grant);
}

const matchUrls = (meta.match || []).map((value) => value.trim());
if (!matchUrls.some((url) => /^https:\/\/www\.nicovideo\.jp\//.test(url))) {
    errors.push('@match に https://www.nicovideo.jp/ がありません');
}
if (!matchUrls.some((url) => /^https:\/\/nicovideo\.jp\//.test(url))) {
    errors.push('@match に https://nicovideo.jp/ がありません');
}

const updateUrl = (meta.updateURL || [])[0] || '';
const downloadUrl = (meta.downloadURL || [])[0] || '';
if (!updateUrl) errors.push('@updateURL がありません');
if (!downloadUrl) errors.push('@downloadURL がありません');
if (updateUrl && !/^https:\/\//.test(updateUrl)) {
    errors.push('@updateURL が https ではありません');
}
if (downloadUrl && !/^https:\/\//.test(downloadUrl)) {
    errors.push('@downloadURL が https ではありません');
}
if (updateUrl && downloadUrl && updateUrl !== downloadUrl) {
    errors.push('@updateURL と @downloadURL が一致しません');
}

if (!/['"]use strict['"]/.test(text)) errors.push('use strict がありません');
if (!/\(\s*function\s*\(\s*\)\s*\{/.test(text)) {
    errors.push('IIFE の開始がありません');
}
if (!/\}\s*\)\s*\(\s*\);?\s*$/.test(text)) {
    errors.push('IIFE の終端がありません');
}

try {
    new vm.Script(text, { filename: file });
} catch (error) {
    errors.push('構文検証に失敗しました: ' + error.message);
}

// visualViewport.scale 変化検出の純関数: 初回・変化・微小変化の挙動を検証する。
const scaleHelper = text.match(
    /const VISUAL_SCALE_CHANGE_THRESHOLD = [^;]+;\n  const detectVisualScaleChange =[\s\S]*?\n  \};/
);
if (!scaleHelper) {
    errors.push('visualViewport.scale 変化検出の純関数がありません');
} else {
    const detectVisualScaleChange = vm.runInNewContext(
        scaleHelper[0] + '\ndetectVisualScaleChange'
    );
    const scaleCases = [
        ['初回(未初期化)は変化なしで現在値を記録', [1.5, 0], false, 1.5],
        ['0.01 以上の変化は検出', [1.5, 1.2], true, 1.5],
        ['0.01 未満の微小変化は無視', [1.505, 1.5], false, 1.5]
    ];
    for (const [name, args, expectedChanged, expectedLast] of scaleCases) {
        const actual = detectVisualScaleChange(...args);
        if (
            actual.changed !== expectedChanged ||
            actual.lastVisualScale !== expectedLast
        ) {
            errors.push(
                'scale 変化検出が不正 (' + name + '): ' + JSON.stringify(actual)
            );
        }
    }
}

const hashedClass = text.match(/common-header-[a-z0-9]{4,}/i);
if (hashedClass) {
    errors.push('ハッシュ固定の class が残っています: ' + hashedClass[0]);
}

// ["attr"] 形式の属性セレクタは無効。文字列連結でも検出する。
if (/'\["'\s*\+\s*[A-Za-z_$][\w$]*\s*\+\s*'"\]'/.test(text)) {
    errors.push('不正な属性セレクタの連結が残っています（["attr"] は無効）');
}

const cssMatch = text.match(/const\s+MOBILE_CSS\s*=\s*String\.raw`([\s\S]*?)`;/);
if (!cssMatch) {
    errors.push('MOBILE_CSS が String.raw で囲まれていません');
} else {
    // 数値はハードコードせず、CSS と JS 主ゲートの相対一致だけを検証する。
    const cssMedia = cssMatch[1].match(/@media[^{]*\(\s*max-width:\s*(\d+)px\s*\)/);
    const jsMedia = text.match(
        /matchMedia\(\s*['"]\(\s*max-width:\s*(\d+)px\s*\)['"]\s*\)/
    );
    if (!cssMedia) {
        errors.push('CSS の @media (max-width) がありません');
    }
    if (!jsMedia) {
        errors.push('JS の matchMedia (max-width) ゲートがありません');
    }
    if (cssMedia && jsMedia && Number(cssMedia[1]) !== Number(jsMedia[1])) {
        errors.push(
            'JS の matchMedia ゲートと CSS @media のしきい値が一致しません: JS=' +
                jsMedia[1] +
                ' CSS=' +
                cssMedia[1]
        );
    }
}


for (const pattern of [
    /\beval\s*\(/,
    /new\s+Function\s*\(/,
    /document\.write\s*\(/,
    /\.innerHTML\s*=/,
    /\.outerHTML\s*=/,
    /insertAdjacentHTML\s*\(/,
    /window\.open\s*\(/,
]) {
    if (pattern.test(text)) errors.push('禁止パターンを検出しました: ' + pattern);
}

if (errors.length) {
    console.error('nicovideo userscript check failed:');
    for (const error of errors) console.error('- ' + error);
    process.exit(1);
}
console.log('nicovideo userscript check: OK (version ' + version + ')');
