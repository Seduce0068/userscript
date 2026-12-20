import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
const corePath = join(currentDir, '..', 'shared', 'gemini-approval-core.mjs');

/**
 * src/shared/gemini-approval-core.mjs をブラウザページへ直接注入できる IIFE 文字列へ変換する。
 * 判定ロジックの単一正本（SSOT）を維持したまま Playwright page.evaluate から利用する。
 */
export const loadBrowserScannerInitScript = async () => {
  const source = await readFile(corePath, 'utf8');
  const stripped = source.replace(/^export\s+(?=(const|let|var|function)\b)/gm, '');
  return `(() => {\n'use strict';\n${stripped}\nglobalThis.__geminiApprovalCore = {\n  SETTLE_DELAY_MS,\n  findConfirmationCard,\n  getButtonCardKind,\n  isClickableButton,\n  scanConfirmationCards,\n};\n})();\n`;
};
