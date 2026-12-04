import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContext, type CliContext } from '../src/cli/context.js';
import { doctorCommand } from '../src/cli/commands/doctor.js';
import { initCommand, type InitPrompts } from '../src/cli/commands/init.js';
import { logsCommand } from '../src/cli/commands/logs.js';
import { runCommand } from '../src/cli/commands/run.js';
import { scheduleCommand } from '../src/cli/commands/schedule.js';
import { statusCommand } from '../src/cli/commands/status.js';
import { disableCommand, enableCommand, uninstallSchedulerCommand } from '../src/cli/commands/toggle.js';
import { triggerCommand } from '../src/cli/commands/trigger.js';
import { buildProgram } from '../src/cli/program.js';
import { loadConfig, saveConfig } from '../src/config/store.js';
import { LaunchdManager } from '../src/scheduler/launchd.js';
import { loadState } from '../src/scheduler/state.js';
import { readLogs } from '../src/utils/logger.js';
import { VERSION } from '../src/version.js';
import { FakeProvider, fakeExec, makeConfig, makeTempPaths } from './helpers.js';

let tmp: Awaited<ReturnType<typeof makeTempPaths>>;
let output: string[];
let ctx: CliContext;
let claude: FakeProvider;
let codex: FakeProvider;
let launchctlCalls: ReturnType<typeof fakeExec>['calls'];
let loaded: boolean;
let pmsetSettings: string;
let pmsetSched: string;

beforeEach(async () => {
  tmp = await makeTempPaths();
  output = [];
  loaded = false;
  pmsetSettings = ' sleep                10\n';
  pmsetSched = 'Repeating power events:\n  wakepoweron at 2:55AM every day\n';
  claude = new FakeProvider('claude', { usageWindow: 'none' });
  claude.windows = [{ state: 'unknown', confidence: 'unknown', source: 'none', detail: 'no query' }];
  codex = new FakeProvider('codex');
  const fe = fakeExec((file, args) => {
    if (file === '/usr/bin/pmset') return { stdout: args[1] === 'sched' ? pmsetSched : pmsetSettings };
    if (args[0] === 'bootstrap') loaded = true;
    if (args[0] === 'bootout') loaded = false;
    if (args[0] === 'print') return { code: loaded ? 0 : 113 };
    return {};
  });
  launchctlCalls = fe.calls;
  ctx = createContext({
    paths: tmp.paths,
    env: { PATH: '/usr/bin' },
    exec: fe.exec,
    providers: { claude, codex },
    launchd: new LaunchdManager({ exec: fe.exec, launchAgentsDir: tmp.paths.launchAgentsDir, uid: 501, platform: 'darwin' }),
    now: () => new Date('2026-11-21T12:00:00Z'),
    systemTimeZone: 'Asia/Kuala_Lumpur',
    nodePath: '/usr/local/bin/node',
    cliEntry: '/usr/local/lib/node_modules/ai-window-scheduler/dist/cli.js',
    out: (l = '') => output.push(l),
    err: (l = '') => output.push(l),
    isInteractive: false,
  });
  process.exitCode = undefined;
});
afterEach(async () => {
  process.exitCode = undefined;
  await tmp.cleanup();
});
// eslint-disable-next-line no-control-regex -- ANSI エスケープを取り除く
const text = () => output.join('\n').replace(/\u001b\[[0-9;]*m/g, '');

describe('aiws init', () => {
  it('configures non-interactively and installs the scheduler', async () => {
    await initCommand(ctx, { yes: true, readyAt: '08:00', timezone: 'Asia/Kuala_Lumpur', providers: 'claude,codex' });
    const c = await loadConfig(tmp.paths.configFile);
    expect(c).toMatchObject({ status: 'ok', config: { readyAt: '08:00', enabled: true, triggerMode: 'conservative' } });
    expect(text()).toContain('Configuration saved successfully');
    expect(text()).toContain('Candidate trigger time: 03:00');
    expect(await ctx.launchd.readInstalledPlist()).toContain('dev.aiws.scheduler');
  });

  it('runs the interactive wizard with prompts', async () => {
    const prompts = {
      checkbox: vi.fn().mockResolvedValue(['codex']),
      input: vi.fn().mockResolvedValueOnce('09:30').mockResolvedValueOnce('mon-fri').mockResolvedValueOnce('Asia/Tokyo'),
      confirm: vi.fn().mockResolvedValue(false),
      select: vi.fn(),
    } as unknown as InitPrompts;
    await initCommand({ ...ctx, isInteractive: true }, {}, prompts);
    const c = await loadConfig(tmp.paths.configFile);
    expect(c).toMatchObject({
      status: 'ok',
      config: { readyAt: '09:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'], timezone: 'Asia/Tokyo', enabled: false },
    });
    expect(prompts.select).not.toHaveBeenCalled(); // Claude 未選択なのでモード質問なし
    expect(await ctx.launchd.readInstalledPlist()).toBeNull();
  });

  it('asks about best-effort mode when Claude is selected', async () => {
    const prompts = {
      checkbox: vi.fn().mockResolvedValue(['claude']),
      input: vi.fn().mockResolvedValueOnce('08:00').mockResolvedValueOnce('daily').mockResolvedValueOnce('Asia/Kuala_Lumpur'),
      confirm: vi.fn().mockResolvedValue(false),
      select: vi.fn().mockResolvedValue('best-effort'),
    } as unknown as InitPrompts;
    await initCommand({ ...ctx, isInteractive: true }, {}, prompts);
    expect((await loadConfig(tmp.paths.configFile)) as { config: { triggerMode: string } }).toMatchObject({
      config: { triggerMode: 'best-effort' },
    });
  });

  it('validates input', async () => {
    await expect(initCommand(ctx, { yes: true, readyAt: '8am' })).rejects.toThrow(/Invalid ready time/);
    await expect(initCommand(ctx, { yes: true, timezone: 'Nope/Nope' })).rejects.toThrow(/Unknown time zone/);
    await expect(initCommand(ctx, { yes: true, days: 'funday' })).rejects.toThrow(/Invalid --days/);
    await expect(initCommand(ctx, { yes: true, providers: 'gemini' })).rejects.toThrow(/Unknown provider/);
  });

  it('does not install the scheduler non-interactively without --yes or --enable', async () => {
    await initCommand(ctx, { readyAt: '08:00', providers: 'codex' });
    expect(await loadConfig(tmp.paths.configFile)).toMatchObject({ config: { enabled: false } });
    expect(await ctx.launchd.readInstalledPlist()).toBeNull();
    expect(text()).toContain('automatic scheduling was not enabled');
  });

  it('installs non-interactively with explicit --enable', async () => {
    await initCommand(ctx, { providers: 'codex', enable: true });
    expect(await ctx.launchd.readInstalledPlist()).not.toBeNull();
  });

  it('detects installed providers by default', async () => {
    claude.installed = false;
    await initCommand(ctx, { yes: true, enable: false });
    const c = await loadConfig(tmp.paths.configFile);
    expect(c).toMatchObject({ config: { providers: { claude: { enabled: false }, codex: { enabled: true } } } });
  });
});

describe('aiws schedule', () => {
  beforeEach(async () =>
    saveConfig(tmp.paths.configFile, makeConfig({ providers: { claude: { enabled: true }, codex: { enabled: true } } })),
  );

  it('updates the global ready time and reinstalls the agent', async () => {
    await scheduleCommand(ctx, undefined, { readyAt: '09:30' });
    expect(text()).toContain('Candidate trigger time: 04:30');
    expect(launchctlCalls.some((c) => c.args[0] === 'bootstrap')).toBe(true);
    expect((await ctx.launchd.readInstalledPlist())!).toContain('<integer>4</integer>');
  });

  it('sets a provider-specific ready time', async () => {
    await scheduleCommand(ctx, 'claude', { readyAt: '07:00' });
    const c = await loadConfig(tmp.paths.configFile);
    expect(c).toMatchObject({ config: { readyAt: '08:00', providers: { claude: { readyAt: '07:00' } } } });
  });

  it('sets the days for all providers and validates', async () => {
    await scheduleCommand(ctx, undefined, { days: 'weekdays' });
    expect(await loadConfig(tmp.paths.configFile)).toMatchObject({ config: { days: ['mon', 'tue', 'wed', 'thu', 'fri'] } });
    expect(text()).toContain('Days: weekdays (mon-fri)');
    await expect(scheduleCommand(ctx, undefined, { days: 'funday' })).rejects.toThrow(/Invalid --days/);
    await expect(scheduleCommand(ctx, 'claude', { days: 'mon' })).rejects.toThrow(/all providers/);
  });

  it('turns notifications on and off', async () => {
    await scheduleCommand(ctx, undefined, { notifications: 'off' });
    expect(await loadConfig(tmp.paths.configFile)).toMatchObject({ config: { notifications: false } });
    expect(text()).toContain('Notifications: off');
    await expect(scheduleCommand(ctx, undefined, { notifications: 'maybe' })).rejects.toThrow(/on" or "off/);
  });

  it('updates tolerance and mode, and validates', async () => {
    await scheduleCommand(ctx, undefined, { tolerance: '15', mode: 'best-effort' });
    expect(await loadConfig(tmp.paths.configFile)).toMatchObject({ config: { timingToleranceMinutes: 15, triggerMode: 'best-effort' } });
    await expect(scheduleCommand(ctx, undefined, { tolerance: '0' })).rejects.toThrow(/tolerance/);
    await expect(scheduleCommand(ctx, undefined, { mode: 'yolo' })).rejects.toThrow(/mode/);
    await expect(scheduleCommand(ctx, 'gemini', {})).rejects.toThrow(/Unknown provider/);
  });
});

describe('aiws status', () => {
  it('outputs machine-readable JSON', async () => {
    await statusCommand(ctx, { json: true });
    expect(JSON.parse(output.join('\n'))).toEqual({ version: VERSION, configured: false });
    output.length = 0;
    await saveConfig(tmp.paths.configFile, makeConfig({ providers: { claude: { enabled: true }, codex: { enabled: true } } }));
    codex.windows = [
      { state: 'active', confidence: 'confirmed', resetsAt: new Date('2026-11-21T13:00:00Z'), usedPercent: 12, source: 'fake' },
    ];
    await statusCommand(ctx, { json: true });
    const s = JSON.parse(output.join('\n'));
    expect(s).toMatchObject({
      configured: true,
      config: { readyAt: '08:00', timezone: 'Asia/Kuala_Lumpur', triggerMode: 'conservative', notifications: true, enabled: true },
      scheduler: { supported: true, loaded: false, active: false },
    });
    expect(s.providers[1]).toMatchObject({
      id: 'codex',
      installed: true,
      auth: { state: 'authenticated' },
      window: { state: 'active', confidence: 'confirmed', resetsAt: '2026-11-21T13:00:00.000Z', usedPercent: 12 },
      nextTrigger: { triggerAt: '2026-11-21T19:00:00.000Z', readyAt: '2026-11-22T00:00:00.000Z' },
    });
    expect(s.providers[0]).toMatchObject({ id: 'claude', window: { state: 'unknown', confidence: 'unknown' } });
    expect(s.providers[0].window.resetsAt).toBeUndefined();
    output.length = 0;
    await statusCommand(ctx, { json: true, offline: true });
    const offline = JSON.parse(output.join('\n'));
    expect(offline.offline).toBe(true);
    expect(offline.providers[1].window).toBeUndefined();
  });

  it('asks to run init when not configured', async () => {
    await statusCommand(ctx, {});
    expect(text()).toContain('aiws init');
  });

  it('distinguishes confirmed, estimated and unknown data', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig({ providers: { claude: { enabled: true }, codex: { enabled: true } } }));
    codex.windows = [
      { state: 'active', confidence: 'confirmed', resetsAt: new Date('2026-11-21T13:00:00Z'), usedPercent: 12, source: 'fake' },
    ];
    await statusCommand(ctx, {});
    const t = text();
    expect(t).toContain(`AI Window Scheduler v${VERSION}`);
    expect(t).toContain('Next trigger: 03:00');
    expect(t).toContain('12% used (Provider-confirmed)');
    // Codex は推定リセット時刻を表示、conservative の Claude は Unknown
    const [claudeText, codexText] = t.split('Codex CLI') as [string, string];
    expect(codexText).toContain('Reset estimate: 08:00');
    expect(claudeText).toContain('Reset estimate: Unknown');
    expect(claudeText).not.toContain('Reset estimate: 08:00');
    expect(t).toContain('Current window: Unknown');
    expect(t).toContain('skipped in conservative mode');
    expect(t).toContain('Scheduler: Enabled in config but LaunchAgent is not loaded');
    // Claude について使用率やリセット時刻を捏造していない
    const claudeSection = t.split('Codex CLI')[0]!;
    expect(claudeSection).not.toMatch(/% used/);
  });

  it('skips provider queries in offline mode', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    await statusCommand(ctx, { offline: true });
    expect(codex.usageCalls).toBe(0);
    expect(text()).toContain('Offline mode');
  });
});

describe('aiws trigger', () => {
  beforeEach(async () =>
    saveConfig(tmp.paths.configFile, makeConfig({ providers: { claude: { enabled: true }, codex: { enabled: true } } })),
  );

  it('dry-run shows the plan without contacting the provider', async () => {
    await triggerCommand(ctx, { dryRun: true });
    expect(text()).toContain('Planned action');
    expect(text()).toContain('the provider was not contacted');
    expect(codex.triggerCalls).toHaveLength(0);
    expect(codex.usageCalls).toBe(0);
    expect(claude.triggerCalls).toHaveLength(0);
  });

  it('requires --yes in non-interactive mode', async () => {
    await expect(triggerCommand(ctx, { provider: 'codex' })).rejects.toThrow(/--yes/);
    expect(codex.triggerCalls).toHaveLength(0);
  });

  it('asks for confirmation interactively and respects "no"', async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    await triggerCommand({ ...ctx, isInteractive: true }, { provider: 'codex' }, confirm);
    expect(confirm).toHaveBeenCalledOnce();
    expect(codex.triggerCalls).toHaveLength(0);
    expect(text()).toContain('Cancelled');
  });

  it('sends one request with --yes and records it', async () => {
    await triggerCommand(ctx, { provider: 'codex', yes: true });
    expect(codex.triggerCalls).toHaveLength(1);
    const state = await loadState(tmp.paths.stateFile);
    expect(state.providers.codex!.records[0]).toMatchObject({ outcome: 'triggered', manual: true });
  });

  it('warns when a window is already active', async () => {
    codex.windows = [{ state: 'active', confidence: 'confirmed', resetsAt: new Date('2026-11-21T14:00:00Z'), usedPercent: 3, source: 'f' }];
    await triggerCommand(ctx, { provider: 'codex', yes: true });
    expect(text()).toContain('will NOT start a new window');
  });

  it('reports failures with a non-zero exit code', async () => {
    codex.triggerResult = {
      ok: false,
      exitCode: 1,
      timedOut: false,
      durationMs: 1,
      error: 'codex exited with code 1',
      safeguardWarnings: [],
    };
    await triggerCommand(ctx, { provider: 'codex', yes: true });
    expect(process.exitCode).toBe(1);
    expect(text()).toContain('Request failed');
  });

  it('refuses to send when the provider is not logged in', async () => {
    claude.auth = { state: 'unauthenticated', detail: 'Run `claude auth login`' };
    await triggerCommand(ctx, { provider: 'claude', yes: true });
    expect(claude.triggerCalls).toHaveLength(0);
    expect(text()).toContain('not logged in');
    expect(text()).toContain('No request was sent');
    expect(process.exitCode).toBe(1);
  });

  it('reports missing CLIs', async () => {
    codex.installed = false;
    await triggerCommand(ctx, { provider: 'codex', yes: true });
    expect(text()).toContain('not installed');
  });
});

describe('aiws enable / disable / uninstall-scheduler', () => {
  beforeEach(async () =>
    saveConfig(tmp.paths.configFile, makeConfig({ enabled: false, providers: { claude: { enabled: true }, codex: { enabled: true } } })),
  );

  it('enables and disables without touching provider CLIs', async () => {
    await enableCommand(ctx);
    expect(await loadConfig(tmp.paths.configFile)).toMatchObject({ config: { enabled: true } });
    expect(await ctx.launchd.isLoaded()).toBe(true);
    expect(text()).toContain('best-effort');

    await disableCommand(ctx);
    expect(await loadConfig(tmp.paths.configFile)).toMatchObject({ config: { enabled: false } });
    expect(await ctx.launchd.isLoaded()).toBe(false);
    expect(await ctx.launchd.readInstalledPlist()).not.toBeNull();
    // launchctl 以外のコマンド（プロバイダ CLI など）は実行していない
    expect(launchctlCalls.every((c) => c.file === '/bin/launchctl')).toBe(true);
    expect(claude.triggerCalls.length + codex.triggerCalls.length).toBe(0);
  });

  it('refuses to enable without providers', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig({ providers: { claude: { enabled: false }, codex: { enabled: false } } }));
    await expect(enableCommand(ctx)).rejects.toThrow(/No providers/);
  });

  it('uninstalls the agent and keeps the config', async () => {
    await enableCommand(ctx);
    await uninstallSchedulerCommand(ctx);
    expect(await ctx.launchd.readInstalledPlist()).toBeNull();
    expect(await loadConfig(tmp.paths.configFile)).toMatchObject({ status: 'ok', config: { enabled: false } });
  });
});

describe('aiws logs / doctor / run', () => {
  it('prints logs with filters', async () => {
    await ctx.logger.info('a', 'claude event', { provider: 'claude' });
    await ctx.logger.warn('b', 'codex event', { provider: 'codex' });
    await logsCommand(ctx, { provider: 'codex' });
    expect(text()).toContain('codex event');
    expect(text()).not.toContain('claude event');
    output.length = 0;
    await logsCommand(ctx, { tail: '1', json: true });
    expect(JSON.parse(output[0]!).message).toBe('codex event');
    await expect(logsCommand(ctx, { tail: '-3' })).rejects.toThrow(/tail/);
  });

  it('shows an empty-log hint', async () => {
    await logsCommand(ctx, {});
    expect(text()).toContain('No log entries yet');
  });

  it('doctor reports a missing config with an actionable hint', async () => {
    await doctorCommand(ctx);
    expect(text()).toContain('Configuration not found');
    expect(text()).toContain('Run `aiws init`');
    expect(process.exitCode).toBe(1);
  });

  it('doctor passes on a healthy setup', async () => {
    await initCommand(ctx, { yes: true, providers: 'codex', timezone: 'Asia/Kuala_Lumpur' });
    output.length = 0;
    await doctorCommand(ctx);
    expect(text()).toContain('Scheduler configured');
    expect(text()).toContain('Configuration valid');
    expect(text()).toContain('A scheduled wake precedes every trigger time (03:00)');
    expect(process.exitCode).toBeUndefined();
  });

  it('doctor warns when no wake is scheduled before the trigger', async () => {
    await initCommand(ctx, { yes: true, providers: 'codex', timezone: 'Asia/Kuala_Lumpur' });
    pmsetSched = "Scheduled power events:\n [0]  wake at 12/05/2026 07:57:15 by 'x'\n";
    output.length = 0;
    await doctorCommand(ctx);
    expect(text()).toContain('No scheduled wake within 30 min before trigger 03:00');
    expect(text()).toContain('sudo pmset repeat wakeorpoweron MTWRFSU 02:55:00');
    expect(process.exitCode).toBeUndefined();
  });

  it('doctor accepts a Mac that never sleeps', async () => {
    await initCommand(ctx, { yes: true, providers: 'codex', timezone: 'Asia/Kuala_Lumpur' });
    pmsetSettings = ' sleep                0 (sleep prevented by powerd)\n';
    pmsetSched = '';
    output.length = 0;
    await doctorCommand(ctx);
    expect(text()).toContain('System sleep is disabled');
  });

  it('doctor flags missing provider CLIs and logged-out providers', async () => {
    await saveConfig(
      tmp.paths.configFile,
      makeConfig({ enabled: false, providers: { claude: { enabled: true }, codex: { enabled: true } } }),
    );
    claude.installed = false;
    codex.auth = { state: 'unauthenticated' };
    await doctorCommand(ctx);
    expect(text()).toContain('Claude Code not found in PATH');
    expect(text()).toContain('Run `codex login`');
  });

  it('rotates oversized launchd output logs', async () => {
    const { mkdir, writeFile, stat } = await import('node:fs/promises');
    const { rotateLaunchdLogs } = await import('../src/cli/commands/run.js');
    await mkdir(tmp.paths.logsDir, { recursive: true });
    const out = `${tmp.paths.logsDir}/launchd.out.log`;
    await writeFile(out, 'x'.repeat(1024 * 1024 + 1));
    await writeFile(`${tmp.paths.logsDir}/launchd.err.log`, 'small');
    await rotateLaunchdLogs(tmp.paths.logsDir);
    await expect(stat(out)).rejects.toThrow();
    expect((await stat(`${out}.1`)).size).toBeGreaterThan(1024 * 1024);
    expect((await stat(`${tmp.paths.logsDir}/launchd.err.log`)).size).toBe(5);
  });

  it('run shows a macOS notification when a trigger fails', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    codex.triggerResult = { ok: false, exitCode: 1, timedOut: false, durationMs: 3, error: 'boom', safeguardWarnings: [] };
    const fe = fakeExec(() => ({}));
    // 再試行の 30 秒待ちを避けるため、許容誤差の終わり近くで実行する
    await runCommand({ ...ctx, exec: fe.exec, now: () => new Date('2026-11-21T19:09:50Z') }, {});
    const osa = fe.calls.filter((c) => c.file === '/usr/bin/osascript');
    expect(osa).toHaveLength(1);
    expect(osa[0]!.args.at(-1)).toContain('Codex CLI: request failed');
  });

  it('run honours AIWS_FORCE_DRY_RUN', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    const c2 = { ...ctx, env: { AIWS_FORCE_DRY_RUN: '1' }, now: () => new Date('2026-11-21T19:00:00Z') };
    await runCommand(c2, {});
    expect(text()).toContain('codex: dry-run');
    expect(codex.triggerCalls).toHaveLength(0);
    expect((await readLogs(tmp.paths.logFile)).some((l) => l.event === 'run.dry-run')).toBe(true);
  });
});

describe('program', () => {
  it('registers all commands', () => {
    const names = buildProgram(() => ctx).commands.map((c) => c.name());
    expect(names).toEqual(
      expect.arrayContaining([
        'init',
        'schedule',
        'status',
        'doctor',
        'logs',
        'trigger',
        'enable',
        'disable',
        'uninstall-scheduler',
        'run',
      ]),
    );
  });
  it('routes options to commands', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    await buildProgram(() => ctx).parseAsync(['node', 'aiws', 'trigger', '--dry-run', '--provider', 'codex']);
    expect(text()).toContain('Planned action');
  });
  it('version matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
    expect(pkg.bin.aiws).toBe('./dist/cli.js');
  });
});
