import { randomBytes } from 'node:crypto';
import { link, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from '../utils/fs.js';

export interface LockHandle {
  release(): Promise<void>;
}

const STALE_MS = 30 * 60 * 1000;
/** 作成直後で中身がまだ書かれていないロックを、この時間は stale とみなさない */
const EMPTY_GRACE_MS = 60 * 1000;

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * 排他ロック（O_EXCL でロックファイルを作成）。
 * 保持プロセスが存在しない、または 30 分以上古いロックは stale として回収する。
 * 取得できなければ null を返す。
 */
export async function acquireLock(file: string, now: () => number = Date.now): Promise<LockHandle | null> {
  await ensureDir(path.dirname(file));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: now() }));
      await handle.close();
      let released = false;
      return {
        async release() {
          if (released) return;
          released = true;
          await rm(file, { force: true });
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const content = await readLockContent(file);
      if (content !== null && (await isStale(file, content, now)) && (await reclaimStale(file, content))) continue;
      return null;
    }
  }
  return null;
}

async function readLockContent(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null; // 直前に解放された。呼び出し側は今回は取得失敗として扱う
  }
}

async function isStale(file: string, content: string, now: () => number): Promise<boolean> {
  if (content === '') {
    // 他プロセスが作成した直後（書き込み前）の可能性がある
    const mtime = await stat(file).then(
      (s) => s.mtimeMs,
      () => 0,
    );
    return now() - mtime > EMPTY_GRACE_MS;
  }
  try {
    const info = JSON.parse(content) as { pid?: number; startedAt?: number };
    if (typeof info.pid !== 'number' || typeof info.startedAt !== 'number') return true;
    if (!isProcessAlive(info.pid)) return true;
    return now() - info.startedAt > STALE_MS;
  } catch {
    return true;
  }
}

/**
 * stale と判断したロックを回収する。
 * 単純に rm すると、別プロセスが同時に回収して作り直したばかりのロックを消す恐れがあるため、
 * rename で自分専用の名前に移してから中身を確かめる。判断したものと違えば（＝他プロセスの
 * 新しいロックだったら）、link で元の名前に戻す（既に別のロックがあれば戻さない）。
 */
/** @internal テスト用に公開 */
export async function reclaimStale(file: string, expected: string): Promise<boolean> {
  const moved = `${file}.stale.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    await rename(file, moved);
  } catch {
    return false; // 他プロセスが先に回収した
  }
  const actual = await readFile(moved, 'utf8').catch(() => null);
  if (actual !== expected) {
    await link(moved, file).catch(() => {});
    await rm(moved, { force: true });
    return false;
  }
  await rm(moved, { force: true });
  return true;
}
