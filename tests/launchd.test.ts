import { execFileSync } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applySchedule, buildPlist, plistEnvironment, scheduleTimes } from '../src/scheduler/install.js';
import { escapeXml, generatePlist, LAUNCHD_LABEL, LaunchdManager } from '../src/scheduler/launchd.js';
import { FakeProvider, fakeExec, makeConfig, makeTempPaths } from './helpers.js';

let tmp: Awaited<ReturnType<typeof makeTempPaths>>;
beforeEach(async () => (tmp = await makeTempPaths()));
afterEach(async () => tmp.cleanup());

const basePlist = {
  label: LAUNCHD_LABEL,
  programArguments: ['/Users/me/My Tools/node', '/Users/me/My Tools/aiws & co/dist/cli.js', 'run'],
  times: [{ hour: 3, minute: 0 }],
  stdoutPath: '/tmp/out.log',
  stderrPath: '/tmp/err.log',
  environment: { PATH: '/usr/bin:/bin' },
  workingDirectory: '/tmp',
};

describe('generatePlist', () => {
  it('produces a valid plist with escaped paths containing spaces', async () => {
    const xml = generatePlist(basePlist);
    expect(xml).toContain('<string>dev.aiws.scheduler</string>');
    expect(xml).toContain('<string>/Users/me/My Tools/aiws &amp; co/dist/cli.js</string>');
    expect(xml).toContain('<key>Hour</key>\n        <integer>3</integer>');
    expect(xml).toContain('<key>RunAtLoad</key>\n    <false/>');
    if (process.platform === 'darwin') {
      const file = path.join(tmp.root, 'test.plist');
      await writeFile(file, xml);
      expect(execFileSync('/usr/bin/plutil', ['-lint', file]).toString()).toContain('OK');
      const json = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]).toString());
      expect(json.ProgramArguments[1]).toBe('/Users/me/My Tools/aiws & co/dist/cli.js');
      expect(json.StartCalendarInterval).toEqual([{ Hour: 3, Minute: 0 }]);
    }
  });
  it('supports multiple trigger times', () => {
    const xml = generatePlist({
      ...basePlist,
      times: [
        { hour: 16, minute: 0 },
        { hour: 17, minute: 30 },
      ],
    });
    expect(xml.match(/<key>Hour<\/key>/g)).toHaveLength(2);
  });
  it('rejects relative executables and empty schedules', () => {
    expect(() => generatePlist({ ...basePlist, programArguments: ['node', 'x'] })).toThrow(/absolute/);
    expect(() => generatePlist({ ...basePlist, programArguments: [] })).toThrow(/absolute/);
    expect(() => generatePlist({ ...basePlist, times: [] })).toThrow(/trigger time/);
  });
  it('escapes XML special characters', () => {
    expect(escapeXml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;');
  });
});

describe('LaunchdManager', () => {
  const make = (handler: Parameters<typeof fakeExec>[0] = () => ({})) => {
    const fe = fakeExec(handler);
    return { ...fe, mgr: new LaunchdManager({ exec: fe.exec, launchAgentsDir: tmp.paths.launchAgentsDir, uid: 501, platform: 'darwin' }) };
  };

  it('installs a user-level agent without sudo', async () => {
    const { mgr, calls } = make();
    await mgr.install('<plist/>');
    expect(await readFile(mgr.plistPath, 'utf8')).toBe('<plist/>');
    expect((await stat(mgr.plistPath)).mode & 0o777).toBe(0o644);
    expect(calls.map((c) => c.args.join(' '))).toEqual([
      'bootout gui/501/dev.aiws.scheduler',
      'enable gui/501/dev.aiws.scheduler',
      `bootstrap gui/501 ${mgr.plistPath}`,
    ]);
    expect(calls.every((c) => c.file === '/bin/launchctl')).toBe(true);
    expect(calls.some((c) => c.file.includes('sudo'))).toBe(false);
  });

  it('surfaces bootstrap failures', async () => {
    const { mgr } = make((_, args) => (args[0] === 'bootstrap' ? { code: 5, stderr: 'Input/output error' } : {}));
    await expect(mgr.install('<plist/>')).rejects.toThrow(/Input\/output error/);
  });

  it('disables while keeping the plist', async () => {
    const { mgr, calls } = make();
    await mgr.install('<plist/>');
    calls.length = 0;
    await mgr.disable();
    expect(calls.map((c) => c.args[0])).toEqual(['bootout', 'disable']);
    expect(await mgr.readInstalledPlist()).toBe('<plist/>');
  });

  it('uninstalls and removes the plist', async () => {
    const { mgr } = make();
    await mgr.install('<plist/>');
    await mgr.uninstall();
    expect(await mgr.readInstalledPlist()).toBeNull();
  });

  it('reports loaded state from launchctl print', async () => {
    expect(await make(() => ({ code: 0 })).mgr.isLoaded()).toBe(true);
    expect(await make(() => ({ code: 113 })).mgr.isLoaded()).toBe(false);
  });

  it('refuses to run on non-macOS platforms', async () => {
    const fe = fakeExec(() => ({}));
    const mgr = new LaunchdManager({ exec: fe.exec, launchAgentsDir: tmp.paths.launchAgentsDir, uid: 1, platform: 'linux' });
    expect(mgr.isSupported()).toBe(false);
    await expect(mgr.install('x')).rejects.toThrow(/macOS/);
    expect(await mgr.isLoaded()).toBe(false);
    expect(fe.calls).toHaveLength(0);
  });
});

describe('applySchedule', () => {
  const env = (handler: Parameters<typeof fakeExec>[0] = () => ({})) => {
    const fe = fakeExec(handler);
    return {
      calls: fe.calls,
      env: {
        paths: tmp.paths,
        providers: { claude: new FakeProvider('claude'), codex: new FakeProvider('codex') },
        launchd: new LaunchdManager({ exec: fe.exec, launchAgentsDir: tmp.paths.launchAgentsDir, uid: 501, platform: 'darwin' as const }),
        now: () => new Date('2026-11-21T00:00:00Z'),
        systemTimeZone: 'Asia/Kuala_Lumpur',
        nodePath: '/usr/local/bin/node',
        cliEntry: '/usr/local/lib/node_modules/ai-window-scheduler/dist/cli.js',
        env: { PATH: '/Users/me/.npm-global/bin:/usr/bin', AIWS_CONFIG_DIR: tmp.paths.configDir, SECRET_TOKEN: 'nope' },
      },
    };
  };

  it('installs the agent with absolute paths when enabled', async () => {
    const { env: e } = env();
    const r = await applySchedule(makeConfig({ providers: { claude: { enabled: true }, codex: { enabled: true, readyAt: '09:30' } } }), e);
    expect(r.action).toBe('installed');
    expect(r.times).toEqual([
      { hour: 3, minute: 0 },
      { hour: 4, minute: 30 },
    ]);
    const xml = (await e.launchd.readInstalledPlist())!;
    expect(xml).toContain('<string>/usr/local/bin/node</string>');
    expect(xml).toContain('<string>run</string>');
    expect(xml).toContain('/Users/me/.npm-global/bin');
    expect(xml).not.toContain('SECRET_TOKEN');
  });

  it('disables the agent when scheduling is turned off', async () => {
    const { env: e, calls } = env();
    await applySchedule(makeConfig(), e);
    calls.length = 0;
    const r = await applySchedule(makeConfig({ enabled: false }), e);
    expect(r.action).toBe('disabled');
    expect(calls.map((c) => c.args[0])).toContain('bootout');
  });

  it('does nothing when disabled and not installed', async () => {
    const { env: e, calls } = env();
    expect((await applySchedule(makeConfig({ enabled: false }), e)).action).toBe('unchanged-disabled');
    expect(calls).toHaveLength(0);
  });

  it('builds a deterministic plist (used by doctor to detect drift)', () => {
    const { env: e } = env();
    expect(buildPlist(makeConfig(), e)).toBe(buildPlist(makeConfig(), e));
    expect(scheduleTimes(makeConfig({ providers: { claude: { enabled: false }, codex: { enabled: false } } }), e)).toEqual([]);
  });

  it('passes only whitelisted environment variables', () => {
    const out = plistEnvironment({ PATH: '/a:/b', HOME: '/h', OPENAI_API_KEY: 'sk-x', CODEX_HOME: '/c' }, '/n/bin/node');
    expect(Object.keys(out).sort()).toEqual(['CODEX_HOME', 'PATH']);
    expect(out.PATH!.split(':')[0]).toBe('/n/bin');
  });
});
