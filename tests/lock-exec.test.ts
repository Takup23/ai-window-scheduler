import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireLock, reclaimStale } from '../src/scheduler/lock.js';
import { addRecord, emptyState, hasHandled, loadState, saveState } from '../src/scheduler/state.js';
import { execFile, which } from '../src/utils/exec.js';
import { makeTempPaths } from './helpers.js';

let tmp: Awaited<ReturnType<typeof makeTempPaths>>;
beforeEach(async () => (tmp = await makeTempPaths()));
afterEach(async () => tmp.cleanup());

describe('lock', () => {
  it('prevents concurrent holders', async () => {
    const a = await acquireLock(tmp.paths.lockFile);
    expect(a).not.toBeNull();
    expect(await acquireLock(tmp.paths.lockFile)).toBeNull();
    await a!.release();
    const b = await acquireLock(tmp.paths.lockFile);
    expect(b).not.toBeNull();
    await b!.release();
  });
  it('recovers locks from dead processes', async () => {
    await mkdir(path.dirname(tmp.paths.lockFile), { recursive: true });
    await writeFile(tmp.paths.lockFile, JSON.stringify({ pid: 999999, startedAt: Date.now() }));
    const l = await acquireLock(tmp.paths.lockFile);
    expect(l).not.toBeNull();
    await l!.release();
  });
  it('recovers very old locks', async () => {
    await mkdir(path.dirname(tmp.paths.lockFile), { recursive: true });
    await writeFile(tmp.paths.lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() - 3600_000 }));
    expect(await acquireLock(tmp.paths.lockFile)).not.toBeNull();
  });
  it('does not reclaim a lock that another process just re-created', async () => {
    await mkdir(path.dirname(tmp.paths.lockFile), { recursive: true });
    const fresh = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
    await writeFile(tmp.paths.lockFile, fresh);
    // 古いロックの中身を見て回収しようとしたが、既に別プロセスの新しいロックに置き換わっていた
    expect(await reclaimStale(tmp.paths.lockFile, JSON.stringify({ pid: 999999, startedAt: 1 }))).toBe(false);
    expect(await readFile(tmp.paths.lockFile, 'utf8')).toBe(fresh);
    expect((await readdir(path.dirname(tmp.paths.lockFile))).filter((f) => f.includes('.stale.'))).toEqual([]);
  });
  it('treats a just-created empty lock as held', async () => {
    await mkdir(path.dirname(tmp.paths.lockFile), { recursive: true });
    await writeFile(tmp.paths.lockFile, '');
    expect(await acquireLock(tmp.paths.lockFile)).toBeNull();
    // 1 分以上空のままなら回収する
    expect(await acquireLock(tmp.paths.lockFile, () => Date.now() + 120_000)).not.toBeNull();
  });
  it('recovers corrupt lock files', async () => {
    await mkdir(path.dirname(tmp.paths.lockFile), { recursive: true });
    await writeFile(tmp.paths.lockFile, 'garbage');
    expect(await acquireLock(tmp.paths.lockFile)).not.toBeNull();
  });
});

describe('state', () => {
  it('round-trips and tracks handled cycles', async () => {
    const s = emptyState();
    addRecord(s, 'codex', { cycleKey: 'k1', at: 'now', outcome: 'skipped', reason: 'r' });
    addRecord(s, 'codex', { cycleKey: 'k2', at: 'now', outcome: 'triggered', reason: 'r' });
    await saveState(tmp.paths.stateFile, s);
    const loaded = await loadState(tmp.paths.stateFile);
    expect(hasHandled(loaded, 'codex', 'k1')).toBe(true);
    expect(hasHandled(loaded, 'codex', 'k2')).toBe(true);
    expect(hasHandled(loaded, 'claude', 'k1')).toBe(false);
  });
  it('caps stored records', () => {
    const s = emptyState();
    for (let i = 0; i < 100; i++) addRecord(s, 'codex', { cycleKey: `k${i}`, at: 'x', outcome: 'skipped', reason: '' });
    expect(s.providers.codex!.records).toHaveLength(60);
    expect(s.providers.codex!.records[0]!.cycleKey).toBe('k40');
  });
  it('recovers from a corrupt state file', async () => {
    await mkdir(tmp.paths.stateDir, { recursive: true });
    await writeFile(tmp.paths.stateFile, '{oops');
    expect(await loadState(tmp.paths.stateFile)).toEqual(emptyState());
  });
  it('quarantines a corrupt or unexpected state file when asked to', async () => {
    await mkdir(tmp.paths.stateDir, { recursive: true });
    await writeFile(tmp.paths.stateFile, '{"version":99}');
    const messages: string[] = [];
    expect(await loadState(tmp.paths.stateFile, { onCorrupt: (m) => void messages.push(m) })).toEqual(emptyState());
    expect(messages[0]).toMatch(/unexpected format.*moved to .*state\.json\.corrupt/);
    expect(await readFile(`${tmp.paths.stateFile}.corrupt`, 'utf8')).toBe('{"version":99}');
    await expect(readFile(tmp.paths.stateFile, 'utf8')).rejects.toThrow();
  });
});

describe('execFile (real subprocess)', () => {
  it('passes arguments without shell interpolation', async () => {
    const r = await execFile(process.execPath, [
      '-e',
      'console.log(JSON.stringify(process.argv.slice(1)))',
      '$(echo pwned)',
      'a b; rm -rf /',
      '',
    ]);
    expect(JSON.parse(r.stdout)).toEqual(['$(echo pwned)', 'a b; rm -rf /', '']);
    expect(r.code).toBe(0);
  });
  it('enforces timeouts', async () => {
    const r = await execFile(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], { timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBeNull();
  });
  it('reports missing executables', async () => {
    const r = await execFile('/nonexistent/aiws-test-binary', []);
    expect(r.spawnError).toBe('ENOENT');
  });
  it('reports non-zero exit codes and stdin input', async () => {
    const r = await execFile(
      process.execPath,
      ['-e', 'process.stdin.on("data",d=>process.stdout.write(d)).on("end",()=>process.exit(3))'],
      { input: 'hi' },
    );
    expect(r).toMatchObject({ code: 3, stdout: 'hi' });
  });
  it('finds executables on PATH', async () => {
    expect(await which('node', path.dirname(process.execPath))).toBe(process.execPath);
    expect(await which('definitely-not-a-real-cmd', '/usr/bin')).toBeNull();
    expect(await which(process.execPath)).toBe(process.execPath);
  });
});
