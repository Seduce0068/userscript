// Build distributable userscripts from TypeScript sources.
// Standalone scripts are transpiled (not bundled) so top-level structure,
// 'use strict', and VERSION constants remain visible to static regression tests.
// Scripts importing shared modules under src/shared/ are bundled as IIFEs.
// Metadata blocks live in src/userscripts/*.meta.txt and are prepended verbatim.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceDir = join(root, 'src', 'userscripts');
const checkOnly = process.argv.includes('--check');

const outputs = {
  'android-devtools': 'Android DevTools & Hardened Log Export.js',
  'force-pwa-everywhere': 'Force PWA Everywhere.js',
  'gemini-default-task': 'gemini-default-task.user.js',
  'gemini-safe-auto-approve': 'gemini-safe-auto-approve.user.js',
  'gemini-swipe-menu': 'gemini-swipe-menu.user.js',
  'global-font-changer': 'globalfontchangeer-2.js',
  'google-hide-ai-overview': 'google-hide-ai-overview.user.js',
  'nicovideo-mobile-ui': 'nicovideo-mobile-ui.js',
  'nicovideo-shorts-blocker': 'nicovideo-shorts-blocker.user.js',
  'open-filter': 'openFilter.js',
  'twitter-tool': 'twitterTool.js',
  'x-video-swipe-blocker': 'x-video-swipe-blocker.user.js',
  'youtube-shorts-blocker': 'youtube-shorts-blocker.user.js',
};

const bundledStems = new Set(['gemini-safe-auto-approve']);

let stale = 0;
for (const [stem, outputName] of Object.entries(outputs)) {
  const header = await readFile(join(sourceDir, `${stem}.meta.txt`), 'utf8');
  const sourcePath = join(sourceDir, `${stem}.ts`);
  let compiledCode = '';

  if (bundledStems.has(stem)) {
    const result = await build({
      entryPoints: [sourcePath],
      bundle: true,
      format: 'iife',
      target: 'es2020',
      write: false,
      minify: false,
      legalComments: 'none',
    });
    compiledCode = result.outputFiles[0].text;
  } else {
    const source = await readFile(sourcePath, 'utf8');
    const result = await transform(source, {
      loader: 'ts',
      target: 'es2020',
      minify: false,
      legalComments: 'none',
    });
    compiledCode = result.code;
  }

  const text = `${header.replace(/\s+$/, '')}\n\n${compiledCode.replace(/\s+$/, '')}\n`;
  const outputPath = join(root, outputName);
  if (checkOnly) {
    let current = '';
    try {
      current = await readFile(outputPath, 'utf8');
    } catch {
      current = '';
    }
    if (current !== text) {
      console.error(`STALE: ${outputName}`);
      stale += 1;
    } else {
      console.log(`OK: ${outputName}`);
    }
    continue;
  }
  await writeFile(outputPath, text, 'utf8');
  console.log(`BUILD: ${outputName}`);
}

if (checkOnly && stale > 0) {
  console.error(`${stale} generated userscript(s) are stale. Run npm run build.`);
  process.exit(1);
}
