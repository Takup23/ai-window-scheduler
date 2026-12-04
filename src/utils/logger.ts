import { appendFile, readFile, rename, stat } from 'node:fs/promises';
import { ensureDir } from './fs.js';
import { redact, redactValue } from './redact.js';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  event: string;
  message: string;
  provider?: string;
  data?: Record<string, unknown>;
}

const MAX_LOG_BYTES = 1024 * 1024; // 1 MiB を超えたらローテーション

/**
 * JSON Lines 形式のログ。書き込み前に必ず redact を通すため、
 * トークンやメールアドレスがファイルに残らない。
 * プロバイダの応答本文（会話内容）は呼び出し側で渡さない方針。
 */
export class Logger {
  constructor(
    private readonly file: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async log(
    level: LogLevel,
    event: string,
    message: string,
    extra: { provider?: string; data?: Record<string, unknown> } = {},
  ): Promise<void> {
    const entry: LogEntry = {
      ts: this.now().toISOString(),
      level,
      event,
      message: redact(message),
      ...(extra.provider ? { provider: extra.provider } : {}),
      ...(extra.data ? { data: redactValue(extra.data) } : {}),
    };
    try {
      await ensureDir(path.dirname(this.file));
      await this.rotateIfNeeded();
      await appendFile(this.file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ログ失敗で本処理を止めない
    }
  }

  info(event: string, message: string, extra?: { provider?: string; data?: Record<string, unknown> }) {
    return this.log('info', event, message, extra);
  }
  warn(event: string, message: string, extra?: { provider?: string; data?: Record<string, unknown> }) {
    return this.log('warn', event, message, extra);
  }
  error(event: string, message: string, extra?: { provider?: string; data?: Record<string, unknown> }) {
    return this.log('error', event, message, extra);
  }
  debug(event: string, message: string, extra?: { provider?: string; data?: Record<string, unknown> }) {
    return this.log('debug', event, message, extra);
  }

  private async rotateIfNeeded(): Promise<void> {
    try {
      const s = await stat(this.file);
      if (s.size > MAX_LOG_BYTES) await rename(this.file, `${this.file}.1`);
    } catch {
      /* ファイルなし */
    }
  }
}

export interface ReadLogsOptions {
  tail?: number;
  provider?: string;
  includeDebug?: boolean;
}

/** ログを読み込む（ローテーション済みファイルも含む） */
export async function readLogs(file: string, options: ReadLogsOptions = {}): Promise<LogEntry[]> {
  const entries: LogEntry[] = [];
  for (const f of [`${file}.1`, file]) {
    let text: string;
    try {
      text = await readFile(f, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line) as LogEntry);
      } catch {
        /* 壊れた行は無視 */
      }
    }
  }
  let filtered = entries.filter(
    (e) => (options.includeDebug || e.level !== 'debug') && (!options.provider || e.provider === options.provider),
  );
  if (options.tail && options.tail > 0) filtered = filtered.slice(-options.tail);
  return filtered;
}
