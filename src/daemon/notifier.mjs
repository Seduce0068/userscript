import { spawn } from 'node:child_process';
import { redactSecrets, sanitizeUrl } from './audit.mjs';

const MAX_CAPTURED_OUTPUT_BYTES = 8192;
const SIGKILL_GRACE_MS = 200;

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

  forget(key) {
    this.seen.delete(key);
  }

  prune(now = Date.now()) {
    for (const [k, expiresAt] of this.seen.entries()) {
      if (expiresAt <= now) {
        this.seen.delete(k);
      }
    }
  }
}

const appendBounded = (current, chunk) => {
  if (current.length >= MAX_CAPTURED_OUTPUT_BYTES) return current;
  return (current + String(chunk)).slice(0, MAX_CAPTURED_OUTPUT_BYTES);
};

const killChildTree = (child, signal) => {
  if (!child || !child.pid) return;
  try {
    // Kill entire process group on POSIX so grandchild processes do not survive timeout.
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Ignore if already exited.
    }
  }
};

export const defaultExecShellCommand = (cmd, { env, stdinText, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', cmd], {
      env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killTimer = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (err) {
        reject(err);
      } else {
        resolve(result);
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChildTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        killChildTree(child, 'SIGKILL');
        finish(new Error(`Notify command timed out after ${timeoutMs}ms`));
      }, SIGKILL_GRACE_MS);
      if (typeof killTimer.unref === 'function') {
        killTimer.unref();
      }
    }, timeoutMs);

    // Commands like notify-send or true may exit without reading stdin; ignore EPIPE.
    child.stdin.on('error', (err) => {
      if (err && err.code === 'EPIPE') return;
    });

    child.stdout.on('data', (chunk) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = appendBounded(stderr, chunk);
    });
    child.on('error', (err) => {
      finish(err);
    });
    child.on('close', (code) => {
      if (timedOut) {
        finish(new Error(`Notify command timed out after ${timeoutMs}ms`));
        return;
      }
      if (code !== 0) {
        const safeErr = redactSecrets(stderr.trim(), 200);
        finish(new Error(`Notify command exited with code ${code}${safeErr ? `: ${safeErr}` : ''}`));
        return;
      }
      finish(null, { stdout: stdout.trim(), stderr: stderr.trim() });
    });

    try {
      child.stdin.end(stdinText);
    } catch {
      // Ignore synchronous write errors if child already exited.
    }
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
      const title = redactSecrets(payload?.title || 'Gemini 承認待ち', 120);
      const body = redactSecrets(payload?.body || '', 300);
      const url = redactSecrets(sanitizeUrl(payload?.url || ''), 300);
      const fingerprint = String(payload?.fingerprint || '');
      const reason = redactSecrets(payload?.reason || '', 120);

      // Do not consume dedup when notifyCmd is unset so dry-run audit logging and future sends stay accurate.
      if (!notifyCmd) {
        return { sent: false, reason: 'no-notify-cmd', dedupKey, title, body, url };
      }

      if (!dedup.shouldNotify(dedupKey, now)) {
        return { sent: false, reason: 'deduplicated', dedupKey };
      }

      const safePayload = {
        event,
        title,
        body,
        url,
        fingerprint,
        reason,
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

      try {
        await execFn(notifyCmd, {
          env,
          stdinText: `${JSON.stringify(safePayload)}\n`,
          timeoutMs,
        });
      } catch (err) {
        // Roll back deduplication so failed notifications can retry on the next cycle.
        dedup.forget(dedupKey);
        throw err;
      }

      return { sent: true, reason: 'ok', dedupKey, title, body, url };
    },
  };
};
