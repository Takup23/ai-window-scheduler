import type { ExecFn } from './exec.js';

export type NotifyFn = (title: string, message: string) => Promise<void>;

/**
 * macOS の通知センターに通知を出す（osascript の display notification）。
 * タイトルと本文は AppleScript の文字列に埋め込まず argv で渡すため、エスケープは不要。
 * 失敗時は例外を投げる（呼び出し側でログに残し、実行自体は止めない）。
 */
export function createMacNotifier(exec: ExecFn): NotifyFn {
  return async (title, message) => {
    const res = await exec(
      '/usr/bin/osascript',
      ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, message],
      { timeoutMs: 10000 },
    );
    if (res.spawnError || res.timedOut || res.code !== 0) {
      throw new Error(
        res.spawnError
          ? `could not run osascript (${res.spawnError})`
          : res.timedOut
            ? 'osascript timed out'
            : `osascript exited with code ${res.code}`,
      );
    }
  };
}
