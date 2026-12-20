import { appendFile, chmod, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const SECRET_PATTERNS = [
  { regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: 'Bearer [REDACTED]' },
  { regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, replacement: '[REDACTED_GH_TOKEN]' },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: '[REDACTED_GH_PAT]' },
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  {
    regex: /\b(token|password|passwd|secret|api[_-]?key|authorization)\s*[:=]\s*([^\s"',;]+)/gi,
    replacement: '$1=[REDACTED]',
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

export const appendAuditEntry = async (filePath, entry) => {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const record = {
    ts: new Date().toISOString(),
    ...entry,
    excerpt: entry.excerpt ? redactSecrets(entry.excerpt, 300) : undefined,
  };
  await appendFile(filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    await chmod(filePath, 0o600);
  } catch {
    // Ignore chmod failures on filesystems that do not support POSIX modes.
  }
  return record;
};
