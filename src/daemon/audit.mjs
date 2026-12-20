import { constants as fsConstants } from 'node:fs';
import { chmod, mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';

const SECRET_PATTERNS = [
  { regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: 'Bearer [REDACTED]' },
  { regex: /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, replacement: 'Basic [REDACTED]' },
  { regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, replacement: '[REDACTED_GH_TOKEN]' },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: '[REDACTED_GH_PAT]' },
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  {
    // JSON / quoted key-value pairs (e.g. "token": "abc", "access_token": "xyz")
    regex:
      /("?)((?:[a-z0-9_-]*_)?(?:token|password|passwd|secret|api[_-]?key|authorization))("?\s*[:=]\s*)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"',;}\]]+))/gi,
    replacement: '$1$2$3[REDACTED]',
  },
];

export const redactSecrets = (text, maxLength = 400) => {
  let out = String(text || '');
  for (const { regex, replacement } of SECRET_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  out = out.replace(/\s+/g, ' ').trim();
  if (out.length > maxLength) {
    return `${out.slice(0, maxLength)}...`;
  }
  return out;
};

/**
 * URL からクエリ文字列・フラグメント（認証トークン等が含まれ得る部分）を除去して正規化する。
 */
export const sanitizeUrl = (rawUrl) => {
  if (!rawUrl) return '';
  try {
    const u = new URL(String(rawUrl));
    return redactSecrets(`${u.origin}${u.pathname}`, 300);
  } catch {
    return redactSecrets(String(rawUrl), 300);
  }
};

const redactValue = (key, value) => {
  if (value === undefined || value === null) return value;
  if (typeof value === 'string') {
    if (key === 'url') return sanitizeUrl(value);
    const limit = key === 'excerpt' ? 300 : 400;
    return redactSecrets(value, limit);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(key, item));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactValue(k, v);
    }
    return out;
  }
  return value;
};

export const appendAuditEntry = async (filePath, entry) => {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await chmod(dir, 0o700);
  } catch {
    // Ignore chmod failures on filesystems that do not support POSIX modes.
  }

  const record = {
    ts: new Date().toISOString(),
    ...redactValue('', entry),
  };

  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_APPEND |
    (fsConstants.O_NOFOLLOW || 0);
  const handle = await open(filePath, flags, 0o600);
  try {
    try {
      await handle.chmod(0o600);
    } catch {
      // Ignore fchmod failures on filesystems that do not support POSIX modes.
    }
    await handle.write(`${JSON.stringify(record)}\n`, null, 'utf8');
  } finally {
    await handle.close();
  }
  return record;
};
