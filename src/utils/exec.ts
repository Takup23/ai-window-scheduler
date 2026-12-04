import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';

export interface ExecOptions {
  /** 作業ディレクトリ */
  cwd?: string;
  /** タイムアウト（ミリ秒）。超過時は SIGTERM → 5 秒後 SIGKILL */
  timeoutMs?: number;
  /** 追加の環境変数 */
  env?: NodeJS.ProcessEnv;
  /** stdin に書き込む文字列（未指定なら stdin は閉じる） */
  input?: string;
  /** stdout/stderr それぞれの最大保持バイト数 */
  maxBuffer?: number;
}

export interface ExecResult {
  /** 終了コード。起動失敗やシグナル終了時は null */
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** 実行ファイルが存在しない等の起動エラー */
  spawnError?: string;
  durationMs: number;
}

export type ExecFn = (file: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

/**
 * シェルを介さずにプロセスを実行する。
 * 引数は配列でそのまま渡すため、シェル展開やインジェクションは発生しない。
 */
export const execFile: ExecFn = (file, args, options = {}) => {
  const started = Date.now();
  const maxBuffer = options.maxBuffer ?? 1024 * 1024;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const child = spawn(file, [...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (result: Omit<ExecResult, 'durationMs' | 'stdout' | 'stderr' | 'timedOut'>) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ ...result, stdout, stderr, timedOut, durationMs: Date.now() - started });
    };

    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
            killTimer.unref();
          }, options.timeoutMs)
        : undefined;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      if (stdout.length < maxBuffer) stdout += d.slice(0, maxBuffer - stdout.length);
    });
    child.stderr.on('data', (d: string) => {
      if (stderr.length < maxBuffer) stderr += d.slice(0, maxBuffer - stderr.length);
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      finish({ code: null, signal: null, spawnError: err.code ?? err.message });
    });
    child.on('close', (code, signal) => finish({ code, signal }));

    child.stdin.on('error', () => {
      /* 子プロセスが stdin を読まずに終了した場合の EPIPE を無視 */
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
};

export type WhichFn = (command: string, envPath?: string) => Promise<string | null>;

/** PATH から実行ファイルの絶対パスを探す（シェルの which 相当） */
export const which: WhichFn = async (command, envPath = process.env.PATH ?? '') => {
  if (command.includes('/')) {
    return (await isExecutable(command)) ? path.resolve(command) : null;
  }
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
};

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}
