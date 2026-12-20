import { spawn } from 'node:child_process';
import { redactSecrets } from './audit.mjs';

export class NotificationDeduplicator {
  constructor(ttlMs = 30 * 60 * 1000) {
    this.ttlMs = ttlMs;
    this.seen = new Map();
  }

  shouldNotify(key, now = Date.now()) {
    this.prune(now);
    const expiresAt = this.seen.get(key);
    if (expiresAt !== undefined && expiresAt > now) {
      return false;
    }
    this.seen.set(key, now + this.ttlMs);
    return true;
  }

  prune(now = Date.now()) {
    for (const [k, expiresAt] of this.seen.entries()) {
      if (expiresAt <= now) {
        this.seen.delete(k);
      }
    }
  }
}

const defaultExecShellCommand = (cmd, { env, stdinText, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', cmd], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`Notify command timed out after ${timeoutMs}ms`));
        return;
      }
      if (code !== 0) {
        reject(new Error(`Notify command exited with code ${code}: ${stderr.trim()}`));
        return;
      }
      resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
    });

    child.stdin.end(stdinText);
  });

/**
 * 外部通知コマンドへ環境変数と stdin JSON でペイロードを渡す。
 * DOM 由来の文字列をシェルコマンド文字列へ直接補間しないことでコマンドインジェクションを防ぐ。
 */
export const createNotifier = ({
  notifyCmd = '',
  timeoutMs = 10000,
  ttlMs = 30 * 60 * 1000,
  execFn = defaultExecShellCommand,
  baseEnv = process.env,
} = {}) => {
  const dedup = new NotificationDeduplicator(ttlMs);

  return {
    dedup,
    async notify(payload, now = Date.now()) {
      const event = String(payload?.event || 'approval-pending');
      const dedupKey = String(payload?.dedupKey || `${event}:${payload?.fingerprint || 'default'}`);
      if (!dedup.shouldNotify(dedupKey, now)) {
        return { sent: false, reason: 'deduplicated', dedupKey };
      }

      const title = redactSecrets(payload?.title || 'Gemini 承認待ち', 120);
      const body = redactSecrets(payload?.body || '', 300);
      const url = String(payload?.url || '');
      const fingerprint = String(payload?.fingerprint || '');

      if (!notifyCmd) {
        return { sent: false, reason: 'no-notify-cmd', dedupKey, title, body };
      }

      const safePayload = {
        event,
        title,
        body,
        url,
        fingerprint,
        reason: payload?.reason || '',
        ts: new Date(now).toISOString(),
      };

      const env = {
        ...baseEnv,
        GEMINI_NOTIFY_EVENT: event,
        GEMINI_NOTIFY_TITLE: title,
        GEMINI_NOTIFY_BODY: body,
        GEMINI_NOTIFY_URL: url,
        GEMINI_NOTIFY_FINGERPRINT: fingerprint,
      };

      await execFn(notifyCmd, {
        env,
        stdinText: `${JSON.stringify(safePayload)}\n`,
        timeoutMs,
      });

      return { sent: true, reason: 'ok', dedupKey, title, body };
    },
  };
};
