import { constants as fsConstants } from 'node:fs';
import { chmod, mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';

// Matches http(s)://, ssh://, postgres://, and protocol-relative //user:pass@host/... URLs
const INLINE_URL_REGEX = /(?:[a-z][a-z0-9+.-]*:)?\/\/[^\s"'<>]+/gi;

const SECRET_PATTERNS = [
  {
    // PEM private key blocks
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    // JSON / single-quoted Authorization / Cookie / Set-Cookie headers
    regex: /(["'])(Authorization|(?:Set-)?Cookie)\1\s*:\s*(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')/gi,
    replacement: '$1$2$1: "[REDACTED]"',
  },
  {
    // Plain Authorization header regardless of scheme (Bearer, Basic, ApiKey, Digest, AWS4, etc.)
    regex: /\bAuthorization\s*:\s*[^\r\n}]+/gi,
    replacement: 'Authorization: [REDACTED]',
  },
  {
    // Plain Cookie / Set-Cookie headers
    regex: /\b((?:Set-)?Cookie)\s*:\s*[^\r\n}]+/gi,
    replacement: '$1: [REDACTED]',
  },
  { regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: 'Bearer [REDACTED]' },
  { regex: /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, replacement: 'Basic [REDACTED]' },
  { regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, replacement: '[REDACTED_GH_TOKEN]' },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: '[REDACTED_GH_PAT]' },
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  {
    // JSON / single-quoted / double-quoted secret key values (supports escaped quotes and bare "code")
    regex:
      /(["']?)([A-Za-z0-9_-]*(?:token|password|passwd|secret|api[_-]?key|private[_-]?key|access[_-]?key|session(?:id)?|auth[_-]?code|authorization|signature)[A-Za-z0-9_-]*|code)(["']?\s*[:=]\s*)(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')/gi,
    replacement: '$1$2$3[REDACTED]',
  },
  {
    // Colon-separated unquoted header/config values (e.g. API_KEY: abc def, code: xyz)
    regex:
      /\b([A-Za-z0-9_-]*(?:token|password|passwd|secret|api[_-]?key|private[_-]?key|access[_-]?key|session(?:id)?|auth[_-]?code|authorization|signature)[A-Za-z0-9_-]*|code)\s*:\s*[^\r\n,;}\]]+/gi,
    replacement: '$1: [REDACTED]',
  },
  {
    // Equals-separated unquoted key=value (includes standalone code= / Authorization= / auth_code=)
    regex:
      /\b([A-Za-z0-9_-]*(?:token|password|passwd|secret|api[_-]?key|private[_-]?key|access[_-]?key|session(?:id)?|auth[_-]?code|authorization|signature)[A-Za-z0-9_-]*|code)\s*=\s*[^\s"',;}\]]+/gi,
    replacement: '$1=[REDACTED]',
  },
];

/**
 * URL から userinfo（user:pass@）・クエリ文字列・フラグメントを除去して正規化する。
 * 不正ポートや複数 @、スキーム相対 URL（//user:pass@host/...）でもフォールバックで確実に除去する。
 */
export const sanitizeUrl = (rawUrl) => {
  if (!rawUrl) return '';
  const input = String(rawUrl);
  const candidate = input.startsWith('//') ? `https:${input}` : input;
  try {
    const u = new URL(candidate);
    const prefix = input.startsWith('//') ? '//' : `${u.protocol}//`;
    return `${prefix}${u.host}${u.pathname}`;
  } catch {
    return input
      .replace(/(\/\/)[^/\s]+@/g, '$1')
      .replace(/[?#][^\s"'<>]*/g, '');
  }
};

export const redactSecrets = (text, maxLength = 400) => {
  let out = String(text || '');

  // First sanitize inline URLs (strips user:pass@, ?code=..., #frag across all schemes & malformed ports)
  out = out.replace(INLINE_URL_REGEX, (match) => sanitizeUrl(match));

  for (const { regex, replacement } of SECRET_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  out = out.replace(/\s+/g, ' ').trim();
  if (out.length > maxLength) {
    return `${out.slice(0, maxLength)}...`;
  }
  return out;
};

const redactValue = (key, value) => {
  if (value === undefined || value === null) return value;
  if (typeof value === 'string') {
    if (key === 'url') return redactSecrets(sanitizeUrl(value), 300);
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
