import { spawn } from 'node:child_process';
import { VERSION } from '../version.js';

/**
 * Codex app-server（JSON-RPC over stdio, JSON Lines）の最小クライアント。
 * 使用するのは公式 CLI が提供する `account/rateLimits/read` のみ（モデル呼び出しなし）。
 * 認証は Codex CLI 自身が保持する資格情報を使い、aiws はトークンに一切触れない。
 *
 * 注意: app-server は stdin を閉じると未応答のリクエストを破棄して終了するため、
 * 応答を受け取ってから終了させる対話型の実装にしている。
 */

export interface RateLimitWindowRaw {
  usedPercent: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}

export interface RateLimitsResponseRaw {
  rateLimits?: {
    limitId?: string | null;
    primary?: RateLimitWindowRaw | null;
    secondary?: RateLimitWindowRaw | null;
    planType?: string | null;
    rateLimitReachedType?: string | null;
  };
  ordinaryUsageAllowed?: boolean | null;
}

export type ReadRateLimitsFn = (
  codexPath: string,
  timeoutMs: number,
  /** SIGTERM 後、終了しなければ SIGKILL するまでの猶予 */
  killGraceMs?: number,
) => Promise<{ ok: true; data: RateLimitsResponseRaw } | { ok: false; error: string }>;

export const readCodexRateLimits: ReadRateLimitsFn = (codexPath, timeoutMs, killGraceMs = 5000) =>
  new Promise((resolve) => {
    let settled = false;
    let exited = false;
    let buffer = '';
    const child = spawn(codexPath, ['app-server'], { shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
    child.on('exit', () => {
      exited = true;
    });

    const done = (result: Awaited<ReturnType<ReadRateLimitsFn>>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      if (!exited) {
        child.kill('SIGTERM');
        // SIGTERM に応じない場合でもプロセスを残さない
        const killTimer = setTimeout(() => {
          if (!exited) child.kill('SIGKILL');
        }, killGraceMs);
        killTimer.unref();
        child.once('exit', () => clearTimeout(killTimer));
      }
      resolve(result);
    };
    const timer = setTimeout(() => done({ ok: false, error: 'codex app-server timed out' }), timeoutMs);
    const send = (msg: object) => {
      if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(msg)}\n`);
    };

    child.on('error', (err: NodeJS.ErrnoException) =>
      done({ ok: false, error: `failed to start codex app-server (${err.code ?? err.message})` }),
    );
    child.on('close', () => done({ ok: false, error: 'codex app-server exited before responding' }));
    child.stdin.on('error', () => {
      /* EPIPE を無視 */
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        let msg: { id?: unknown; result?: unknown; error?: { message?: string } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return done({ ok: false, error: `initialize failed: ${msg.error.message ?? 'unknown error'}` });
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read' });
        } else if (msg.id === 2) {
          if (msg.error) return done({ ok: false, error: `account/rateLimits/read failed: ${msg.error.message ?? 'unknown error'}` });
          return done({ ok: true, data: (msg.result ?? {}) as RateLimitsResponseRaw });
        }
      }
    });

    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'aiws', version: VERSION } } });
  });
