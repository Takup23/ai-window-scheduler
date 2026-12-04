import { mkdir, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveConfig } from '../src/config/store.js';
import { RETRY_DELAY_MS, runScheduled, type EngineDeps } from '../src/scheduler/engine.js';
import { acquireLock } from '../src/scheduler/lock.js';
import { loadState, saveState } from '../src/scheduler/state.js';
import { Logger, readLogs } from '../src/utils/logger.js';
import { FakeProvider, makeConfig, makeTempPaths } from './helpers.js';

// KL 03:00 on 2026-11-22 = 2026-11-21T19:00Z
const TRIGGER = new Date('2026-11-21T19:00:00Z');

let tmp: Awaited<ReturnType<typeof makeTempPaths>>;
let claude: FakeProvider;
let codex: FakeProvider;
let now: Date;
let deps: EngineDeps;

beforeEach(async () => {
  tmp = await makeTempPaths();
  claude = new FakeProvider('claude', { usageWindow: 'none' });
  claude.windows = [{ state: 'unknown', confidence: 'unknown', source: 'none' }];
  codex = new FakeProvider('codex');
  now = TRIGGER;
  deps = {
    paths: tmp.paths,
    providers: { claude, codex },
    logger: new Logger(tmp.paths.logFile, () => now),
    now: () => now,
    // 実際には待たず、時計だけ進める
    sleep: async (ms) => {
      now = new Date(now.getTime() + ms);
    },
  };
});
afterEach(async () => tmp.cleanup());

describe('runScheduled', () => {
  it('does nothing without configuration', async () => {
    expect((await runScheduled(deps)).status).toBe('not-configured');
  });

  it('reports invalid configuration', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    await writeFile(tmp.paths.configFile, '{"version":1}');
    expect((await runScheduled(deps)).status).toBe('error');
  });

  it('does nothing when disabled', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig({ enabled: false }));
    expect((await runScheduled(deps)).status).toBe('disabled');
    expect(codex.triggerCalls).toHaveLength(0);
  });

  it('skips when another run holds the lock', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    const lock = await acquireLock(tmp.paths.lockFile);
    expect((await runScheduled(deps)).status).toBe('locked');
    await lock!.release();
    expect(codex.triggerCalls).toHaveLength(0);
  });

  it('triggers when due and the provider confirms no active window, then verifies', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    const reset = new Date(TRIGGER.getTime() + 300 * 60000);
    codex.windows = [
      { state: 'inactive', confidence: 'confirmed', source: 'fake' },
      { state: 'active', confidence: 'confirmed', resetsAt: reset, source: 'fake', usedPercent: 1 },
    ];
    const s = await runScheduled(deps);
    expect(s.results).toEqual([expect.objectContaining({ provider: 'codex', outcome: 'triggered' })]);
    expect(codex.triggerCalls).toHaveLength(1);
    expect(codex.triggerCalls[0]!.cwd).toBe(tmp.paths.sandboxDir);
    expect(codex.triggerCalls[0]!.timeoutMs).toBe(120000);
    const state = await loadState(tmp.paths.stateFile);
    expect(state.providers.codex!.records[0]).toMatchObject({ outcome: 'triggered', cycleKey: '2026-11-22@08:00/300m' });
    expect(state.providers.codex!.lastWindow).toMatchObject({ confidence: 'confirmed', resetsAt: reset.toISOString() });
    const logs = await readLogs(tmp.paths.logFile);
    expect(logs.some((l) => l.event === 'trigger.verified')).toBe(true);
  });

  it('warns when the verified reset time is not aligned with the ready time', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    const reset = new Date(TRIGGER.getTime() + 200 * 60000); // 100 分早い
    codex.windows = [
      { state: 'inactive', confidence: 'confirmed', source: 'fake' },
      { state: 'active', confidence: 'confirmed', resetsAt: reset, source: 'fake' },
    ];
    await runScheduled(deps);
    const logs = await readLogs(tmp.paths.logFile);
    const misaligned = logs.find((l) => l.event === 'trigger.misaligned');
    expect(misaligned?.level).toBe('warn');
    expect(misaligned?.message).toMatch(/100 min earlier/);
    expect(logs.some((l) => l.event === 'trigger.verified')).toBe(false);
  });

  it('does not warn when the verified reset time is within tolerance', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.windows = [
      { state: 'inactive', confidence: 'confirmed', source: 'fake' },
      { state: 'active', confidence: 'confirmed', resetsAt: new Date(TRIGGER.getTime() + 303 * 60000), source: 'fake' },
    ];
    await runScheduled(deps);
    const logs = await readLogs(tmp.paths.logFile);
    expect(logs.some((l) => l.event === 'trigger.misaligned')).toBe(false);
    expect(logs.some((l) => l.event === 'trigger.verified')).toBe(true);
  });

  it('logs and quarantines a corrupt state file', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    await mkdir(tmp.paths.stateDir, { recursive: true });
    await writeFile(tmp.paths.stateFile, '{oops');
    await runScheduled(deps);
    expect((await readLogs(tmp.paths.logFile)).some((l) => l.event === 'state.corrupt' && l.level === 'warn')).toBe(true);
    expect((await loadState(tmp.paths.stateFile)).providers.codex!.records).toHaveLength(1);
  });

  it('prevents duplicate triggers for the same window', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    await runScheduled(deps);
    now = new Date(TRIGGER.getTime() + 2 * 60000);
    const second = await runScheduled(deps);
    expect(second.results[0]!.outcome).toBe('duplicate');
    expect(codex.triggerCalls).toHaveLength(1);
  });

  it('skips when an active window exists', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.windows = [
      { state: 'active', confidence: 'confirmed', resetsAt: new Date(TRIGGER.getTime() + 3600000), source: 'fake', usedPercent: 20 },
    ];
    const s = await runScheduled(deps);
    expect(s.results[0]).toMatchObject({ outcome: 'skipped' });
    expect(codex.triggerCalls).toHaveLength(0);
    const state = await loadState(tmp.paths.stateFile);
    expect(state.providers.codex!.records[0]!.reason).toMatch(/^active-window/);
  });

  it('skips unknown state in conservative mode', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig({ providers: { claude: { enabled: true }, codex: { enabled: false } } }));
    const s = await runScheduled(deps);
    expect(s.results[0]).toMatchObject({ provider: 'claude', outcome: 'skipped' });
    expect(claude.triggerCalls).toHaveLength(0);
  });

  it('triggers unknown state in best-effort mode and stores an estimate', async () => {
    await saveConfig(
      tmp.paths.configFile,
      makeConfig({ triggerMode: 'best-effort', providers: { claude: { enabled: true, model: 'haiku' }, codex: { enabled: false } } }),
    );
    const s = await runScheduled(deps);
    expect(s.results[0]).toMatchObject({ provider: 'claude', outcome: 'triggered' });
    expect(claude.triggerCalls[0]!.model).toBe('haiku');
    const state = await loadState(tmp.paths.stateFile);
    expect(state.providers.claude!.lastWindow).toMatchObject({ confidence: 'estimated' });
  });

  it('does not send a best-effort request into a window aiws started earlier', async () => {
    await saveConfig(
      tmp.paths.configFile,
      makeConfig({ triggerMode: 'best-effort', providers: { claude: { enabled: true }, codex: { enabled: false } } }),
    );
    // 10 分前の手動トリガーで記録された推定窓
    await saveState(tmp.paths.stateFile, {
      version: 1,
      providers: {
        claude: {
          records: [],
          lastWindow: {
            resetsAt: new Date(TRIGGER.getTime() + 290 * 60000).toISOString(),
            confidence: 'estimated',
            source: 'local estimate',
            observedAt: TRIGGER.toISOString(),
          },
        },
      },
    });
    const s = await runScheduled(deps);
    expect(s.results[0]).toMatchObject({ provider: 'claude', outcome: 'skipped' });
    expect(claude.triggerCalls).toHaveLength(0);
    expect((await loadState(tmp.paths.stateFile)).providers.claude!.records[0]!.reason).toMatch(/^recent-trigger/);
  });

  it('records missed executions and never sends late requests', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    now = new Date(TRIGGER.getTime() + 90 * 60000); // スリープ復帰で 90 分遅れ
    const s = await runScheduled(deps);
    expect(s.results[0]!.outcome).toBe('missed');
    expect(codex.triggerCalls).toHaveLength(0);
    expect(codex.usageCalls).toBe(0);
    const logs = await readLogs(tmp.paths.logFile);
    expect(logs.filter((l) => l.event === 'run.missed')).toHaveLength(1);
    // 2 回目の遅延起動では重複記録しない
    now = new Date(TRIGGER.getTime() + 100 * 60000);
    await runScheduled(deps);
    expect((await readLogs(tmp.paths.logFile)).filter((l) => l.event === 'run.missed')).toHaveLength(1);
  });

  it('does nothing on days that are not selected', async () => {
    // TRIGGER は日曜（2026-11-22）の ready に対応する
    await saveConfig(tmp.paths.configFile, makeConfig({ days: ['mon', 'tue', 'wed', 'thu', 'fri'] }));
    const s = await runScheduled(deps);
    expect(s.results[0]).toMatchObject({ outcome: 'not-due', message: expect.stringContaining('2026-11-23 03:00') });
    expect(codex.usageCalls).toBe(0);
    expect(codex.triggerCalls).toHaveLength(0);
    expect((await loadState(tmp.paths.stateFile)).providers.codex).toBeUndefined();
  });

  it('does nothing when not due', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    now = new Date('2026-11-21T08:00:00Z');
    const s = await runScheduled(deps);
    expect(s.results[0]!.outcome).toBe('not-due');
    expect(codex.usageCalls).toBe(0);
  });

  it('dry-run never contacts the provider for a request', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    const s = await runScheduled({ ...deps, dryRun: true });
    expect(s.results[0]!.outcome).toBe('dry-run');
    expect(codex.triggerCalls).toHaveLength(0);
  });

  it('records provider command failures', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.triggerResult = {
      ok: false,
      exitCode: 1,
      timedOut: false,
      durationMs: 3,
      error: 'codex exited with code 1',
      safeguardWarnings: [],
    };
    const s = await runScheduled(deps);
    expect(s.results[0]!.outcome).toBe('failed');
    const state = await loadState(tmp.paths.stateFile);
    expect(state.providers.codex!.records[0]!.outcome).toBe('failed');
  });

  it('records request timeouts', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.triggerResult = {
      ok: false,
      exitCode: null,
      timedOut: true,
      durationMs: 120000,
      error: 'timed out after 120s',
      safeguardWarnings: [],
    };
    const s = await runScheduled(deps);
    expect(s.results[0]!.message).toContain('timed out');
  });

  it('skips missing or logged-out CLIs', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.installed = false;
    expect((await runScheduled(deps)).results[0]!.outcome).toBe('skipped');
    expect(codex.triggerCalls).toHaveLength(0);
  });

  it('skips when not authenticated', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.auth = { state: 'unauthenticated' };
    expect((await runScheduled(deps)).results[0]!.outcome).toBe('skipped');
  });

  it("keeps earlier providers' records when a later provider throws", async () => {
    await saveConfig(
      tmp.paths.configFile,
      makeConfig({ triggerMode: 'best-effort', providers: { claude: { enabled: true }, codex: { enabled: true } } }),
    );
    codex.getUsageWindow = async () => {
      throw new Error('boom');
    };
    const s = await runScheduled(deps);
    expect(s.status).toBe('ok');
    expect(s.results).toEqual([
      expect.objectContaining({ provider: 'claude', outcome: 'triggered' }),
      expect.objectContaining({ provider: 'codex', outcome: 'error', message: expect.stringContaining('boom') }),
    ]);
    const state = await loadState(tmp.paths.stateFile);
    expect(state.providers.claude!.records[0]).toMatchObject({ outcome: 'triggered' });
    // 次の起動（tolerance 内）で Claude に二重送信しない
    now = new Date(TRIGGER.getTime() + 5 * 60000);
    await runScheduled(deps);
    expect(claude.triggerCalls).toHaveLength(1);
  });

  describe('retry after a failed request', () => {
    const failure = { ok: false, exitCode: 1, timedOut: false, durationMs: 3, error: 'codex exited with code 1', safeguardWarnings: [] };
    let sleeps: number[];
    beforeEach(() => {
      sleeps = [];
      deps.sleep = async (ms) => {
        sleeps.push(ms);
        now = new Date(now.getTime() + ms);
      };
    });

    it('retries once and records the success', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      const results = [failure, { ok: true, exitCode: 0, timedOut: false, durationMs: 3, safeguardWarnings: [] }];
      codex.triggerMinimalRequest = async (o) => {
        codex.triggerCalls.push(o);
        return results[codex.triggerCalls.length - 1]!;
      };
      codex.windows = [{ state: 'inactive', confidence: 'confirmed', source: 'fake' }];
      const s = await runScheduled(deps);
      expect(s.results[0]).toMatchObject({ outcome: 'triggered' });
      expect(codex.triggerCalls).toHaveLength(2);
      expect(sleeps).toEqual([RETRY_DELAY_MS]);
      const state = await loadState(tmp.paths.stateFile);
      expect(state.providers.codex!.records.map((r) => r.outcome)).toEqual(['failed', 'triggered']);
    });

    it('gives up after one retry', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      codex.triggerResult = failure;
      const s = await runScheduled(deps);
      expect(s.results[0]).toMatchObject({ outcome: 'failed' });
      expect(codex.triggerCalls).toHaveLength(2);
    });

    it('does not retry when the provider now reports an active window', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      codex.triggerResult = { ...failure, timedOut: true, exitCode: null, error: 'timed out' };
      codex.windows = [
        { state: 'inactive', confidence: 'confirmed', source: 'fake' },
        { state: 'active', confidence: 'confirmed', resetsAt: new Date(TRIGGER.getTime() + 300 * 60000), source: 'fake' },
      ];
      const s = await runScheduled(deps);
      expect(s.results[0]).toMatchObject({ outcome: 'failed' });
      expect(codex.triggerCalls).toHaveLength(1);
    });

    it('does not retry when the CLI is now logged out', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      codex.triggerResult = failure;
      codex.checkAuthentication = async () => (codex.triggerCalls.length > 0 ? { state: 'unauthenticated' } : { state: 'authenticated' });
      await runScheduled(deps);
      expect(codex.triggerCalls).toHaveLength(1);
    });

    it('does not retry when the retry would fall outside the tolerance', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      codex.triggerResult = failure;
      now = new Date(TRIGGER.getTime() + 9.8 * 60000);
      await runScheduled(deps);
      expect(codex.triggerCalls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    });

    it('does not retry on success', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      await runScheduled(deps);
      expect(codex.triggerCalls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    });
  });

  describe('notifications', () => {
    let notes: Array<{ title: string; message: string }>;
    beforeEach(() => {
      notes = [];
      deps.notify = async (title, message) => {
        notes.push({ title, message });
      };
    });
    const failure = { ok: false, exitCode: 1, timedOut: false, durationMs: 3, error: 'codex exited with code 1', safeguardWarnings: [] };

    it('notifies once about a failed request', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      codex.triggerResult = failure;
      await runScheduled(deps);
      expect(notes).toHaveLength(1);
      expect(notes[0]!.message).toContain('Codex CLI: request failed');
      expect((await readLogs(tmp.paths.logFile)).some((l) => l.event === 'notify.sent')).toBe(true);
    });

    it('notifies about a new missed trigger only once', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      now = new Date(TRIGGER.getTime() + 90 * 60000);
      await runScheduled(deps);
      now = new Date(TRIGGER.getTime() + 100 * 60000);
      await runScheduled(deps);
      expect(notes).toHaveLength(1);
      expect(notes[0]!.message).toContain('trigger missed');
    });

    it('combines several providers into one notification', async () => {
      await saveConfig(
        tmp.paths.configFile,
        makeConfig({ triggerMode: 'best-effort', providers: { claude: { enabled: true }, codex: { enabled: true } } }),
      );
      claude.triggerResult = failure;
      codex.getUsageWindow = async () => {
        throw new Error('boom');
      };
      await runScheduled(deps);
      expect(notes).toHaveLength(1);
      expect(notes[0]!.message).toMatch(/Claude Code: request failed\nCodex CLI: unexpected error/);
    });

    it('stays quiet on success, skips, dry-run and when disabled', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      await runScheduled(deps); // 成功
      codex.windows = [{ state: 'active', confidence: 'confirmed', resetsAt: new Date(TRIGGER.getTime() + 3600000), source: 'fake' }];
      now = new Date(TRIGGER.getTime() + 24 * 3600000);
      await runScheduled(deps); // スキップ
      codex.triggerResult = failure;
      codex.windows = [{ state: 'inactive', confidence: 'confirmed', source: 'fake' }];
      now = new Date(TRIGGER.getTime() + 2 * 24 * 3600000);
      await runScheduled({ ...deps, dryRun: true });
      await saveConfig(tmp.paths.configFile, makeConfig({ notifications: false }));
      await runScheduled(deps); // 失敗するが通知オフ
      expect(codex.triggerCalls.length).toBeGreaterThan(1);
      expect(notes).toEqual([]);
    });

    it('does not fail the run when the notification cannot be shown', async () => {
      await saveConfig(tmp.paths.configFile, makeConfig());
      codex.triggerResult = failure;
      deps.notify = async () => {
        throw new Error('osascript exited with code 1');
      };
      expect((await runScheduled(deps)).status).toBe('ok');
      expect((await readLogs(tmp.paths.logFile)).some((l) => l.event === 'notify.failed')).toBe(true);
    });
  });

  it('logs safeguard warnings', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.triggerResult = {
      ok: true,
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      safeguardWarnings: ['model attempted a command_execution action'],
    };
    await runScheduled(deps);
    expect((await readLogs(tmp.paths.logFile)).some((l) => l.event === 'trigger.safeguard')).toBe(true);
  });
});
