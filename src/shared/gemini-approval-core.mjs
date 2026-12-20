export const ALLOW_LABEL = /^(許可する|allow|approve|continue)$/i;
export const MCP_ALLOW_LABEL = /^(常に許可|always allow)$/i;
export const DENY_LABEL = /^(許可しない|deny|reject|cancel|don't allow)$/i;
export const SETTLE_DELAY_MS = 500;
export const MAX_ANCESTOR_DEPTH = 4;
export const MAX_CARD_BUTTONS = 8;
export const MAX_CARD_TEXT_LENGTH = 2000;

export const CONFIRMATION_MARKERS = [
  'この操作を続行してもよろしいですか',
  'potentially unsafe',
  'リスクを確認',
];

export const MCP_CONFIRMATION_MARKERS = [
  'の使用を許可しますか',
  'このアプリでの操作を許可し',
  '次回以降は確認しないようにします',
  'let gemini use',
  'without asking again',
];

export const norm = (value) => (value || '').replace(/\s+/g, ' ').trim();

export const isConfirmationCardText = (text, kind) => {
  const normalized = norm(text);
  if (!normalized || normalized.length > MAX_CARD_TEXT_LENGTH) return false;
  const lower = normalized.toLowerCase();
  const markers = kind === 'mcp' ? MCP_CONFIRMATION_MARKERS : CONFIRMATION_MARKERS;
  return markers.some((marker) => lower.includes(marker.toLowerCase()));
};

export const getButtonCardKind = (btn) => {
  const label = norm(btn?.textContent);
  if (ALLOW_LABEL.test(label)) return 'task';
  if (MCP_ALLOW_LABEL.test(label)) return 'mcp';
  return null;
};

export const isElementVisible = (el, win = typeof window !== 'undefined' ? window : null) => {
  let cur = el;
  while (cur) {
    if (cur.hasAttribute('hidden') || cur.hasAttribute('inert')) return false;
    if (cur.getAttribute('aria-hidden') === 'true') return false;
    if (win && typeof win.getComputedStyle === 'function') {
      const style = win.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (cur === el && style.pointerEvents === 'none') return false;
    }
    cur = cur.parentElement;
  }
  return true;
};

export const isClickableButton = (btn, win = typeof window !== 'undefined' ? window : null) => {
  if (typeof HTMLElement !== 'undefined' && !(btn instanceof HTMLElement)) return false;
  if (!btn || typeof btn.hasAttribute !== 'function') return false;
  if (btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  return isElementVisible(btn, win);
};

/**
 * ボタン文言とコードブロック（pre/code）を除いたカード本文を返す。
 * 長大なスクリプト本文で MAX_CARD_TEXT_LENGTH を超過する誤拒否や、
 * スクリプト内の文字列による誤一致を防ぐ。
 */
export const extractNonButtonText = (card, buttons) => {
  if (typeof card.cloneNode === 'function') {
    const clone = card.cloneNode(true);
    for (const el of Array.from(clone.querySelectorAll('button, [role="button"], pre, code'))) {
      el.remove();
    }
    return norm(clone.textContent);
  }

  const excluded = new Set();
  for (const b of buttons) {
    const label = norm(b.textContent);
    if (label) excluded.add(label);
  }
  for (const codeEl of Array.from(card.querySelectorAll('pre, code'))) {
    const codeText = norm(codeEl.textContent);
    if (codeText) excluded.add(codeText);
  }
  let stripped = norm(card.textContent);
  if (!stripped) return '';
  for (const item of excluded) {
    stripped = stripped.split(item).join(' ');
  }
  return norm(stripped);
};

/**
 * カード内のコードブロック（pre/code）のテキストを改行・タブを保持したまま抽出する。
 * デーモン側のポリシー分類で複数行コマンドやシェルメタ文字を正確に検査するために使用する。
 */
export const extractCodeBlocksText = (card) => {
  if (!card || typeof card.querySelectorAll !== 'function') return '';
  const blocks = Array.from(card.querySelectorAll('pre, code'));
  const seen = new Set();
  const parts = [];
  for (const el of blocks) {
    const text = String(el.textContent || '').trim();
    if (text && !seen.has(text)) {
      seen.add(text);
      parts.push(text);
    }
  }
  return parts.join('\n');
};

export const isValidConfirmationContainer = (
  container,
  allowBtn,
  kind,
  win = typeof window !== 'undefined' ? window : null
) => {
  if (!isElementVisible(container, win)) return false;
  const buttons = Array.from(container.querySelectorAll('button, [role="button"]'));
  if (buttons.length < 2 || buttons.length > MAX_CARD_BUTTONS) return false;
  const hasDeny = buttons.some(
    (b) => b !== allowBtn && isClickableButton(b, win) && DENY_LABEL.test(norm(b.textContent))
  );
  if (!hasDeny) return false;
  const bodyText = extractNonButtonText(container, buttons);
  return isConfirmationCardText(bodyText, kind);
};

/**
 * 誤爆防止のため、まず role="dialog" / role="alertdialog" / dialog 境界を確認し、
 * なければ allowBtn の直近祖先（最大 4 階層、ボタン数・文字数上限あり）から
 * 許可/拒否ボタンペアと確認文言（ボタン文字・コードブロック除外後）が一致する最小共通祖先のみを対象とする。
 */
export const findConfirmationCard = (
  allowBtn,
  kind,
  win = typeof window !== 'undefined' ? window : null
) => {
  const dialog = allowBtn.closest('[role="dialog"], [role="alertdialog"], dialog');
  if (dialog) {
    return isValidConfirmationContainer(dialog, allowBtn, kind, win) ? dialog : null;
  }

  let cur = allowBtn.parentElement;
  for (let i = 0; cur && i < MAX_ANCESTOR_DEPTH; i += 1, cur = cur.parentElement) {
    if (isValidConfirmationContainer(cur, allowBtn, kind, win)) {
      return cur;
    }
  }
  return null;
};

/**
 * ブラウザ/Node 共通で使える軽量な決定論的フィンガープリント（FNV-1a 32bit x 2）。
 */
export const buildCardFingerprint = (kind, bodyText, codeText = '', allowLabel = '') => {
  const input = `${kind}|${norm(allowLabel)}|${norm(bodyText)}|${norm(codeText)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${kind}-${part1}${part2}`;
};

export const scanConfirmationCards = (
  rootDoc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null
) => {
  if (!rootDoc || typeof rootDoc.querySelectorAll !== 'function') return [];
  const buttons = Array.from(rootDoc.querySelectorAll('button, [role="button"]'));
  const matches = [];
  for (const btn of buttons) {
    const kind = getButtonCardKind(btn);
    if (!kind) continue;
    if (!isClickableButton(btn, win)) continue;
    const card = findConfirmationCard(btn, kind, win);
    if (!card) continue;
    const cardButtons = Array.from(card.querySelectorAll('button, [role="button"]'));
    const allowLabel = norm(btn.textContent);
    const bodyText = extractNonButtonText(card, cardButtons);
    const codeText = extractCodeBlocksText(card);
    const fingerprint = buildCardFingerprint(kind, bodyText, codeText, allowLabel);
    matches.push({
      kind,
      allowBtn: btn,
      card,
      allowLabel,
      bodyText,
      codeText,
      fingerprint,
    });
  }
  return matches;
};
