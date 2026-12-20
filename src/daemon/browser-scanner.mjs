import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const currentDir = dirname(fileURLToPath(import.meta.url));
const corePath = join(currentDir, '..', 'shared', 'gemini-approval-core.mjs');

/**
 * src/shared/gemini-approval-core.mjs を esbuild で IIFE バンドルし、
 * globalThis.__geminiApprovalCore としてブラウザページへ注入できるスクリプトを返す。
 */
export const loadBrowserScannerInitScript = async () => {
  const result = await build({
    entryPoints: [corePath],
    bundle: true,
    format: 'iife',
    globalName: '__geminiApprovalCore',
    target: 'es2020',
    write: false,
    minify: false,
    legalComments: 'none',
  });
  return `${result.outputFiles[0].text}\nglobalThis.__geminiApprovalCore = __geminiApprovalCore;\n`;
};
