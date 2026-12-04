import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateConfig } from '../src/config/migrate.js';
import { resolvePaths } from '../src/config/paths.js';
import { configSchema, defaultConfig, providerReadyAt } from '../src/config/schema.js';
import { loadConfig, requireConfig, saveConfig } from '../src/config/store.js';
import { makeConfig, makeTempPaths } from './helpers.js';

let tmp: Awaited<ReturnType<typeof makeTempPaths>>;
beforeEach(async () => (tmp = await makeTempPaths()));
afterEach(async () => tmp.cleanup());

describe('config schema', () => {
  it('applies defaults', () => {
    const c = defaultConfig('Asia/Tokyo');
    expect(c).toMatchObject({ version: 1, readyAt: '08:00', enabled: false, triggerMode: 'conservative', timingToleranceMinutes: 10 });
    expect(c.providers.claude.enabled).toBe(false);
    expect(c.days).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  });
  it('rejects an empty or unknown day list', () => {
    const base = { version: 1, timezone: 'Asia/Tokyo', readyAt: '08:00' };
    expect(configSchema.safeParse({ ...base, days: [] }).success).toBe(false);
    expect(configSchema.safeParse({ ...base, days: ['funday'] }).success).toBe(false);
  });
  it('accepts the documented example', () => {
    const r = configSchema.safeParse({
      version: 1,
      timezone: 'Asia/Kuala_Lumpur',
      readyAt: '08:00',
      enabled: true,
      triggerMode: 'conservative',
      providers: { claude: { enabled: true }, codex: { enabled: true } },
      timingToleranceMinutes: 10,
    });
    expect(r.success).toBe(true);
  });
  it.each([
    [{ readyAt: '8:00' }, 'readyAt'],
    [{ timezone: 'Nowhere/City' }, 'timezone'],
    [{ triggerMode: 'aggressive' }, 'triggerMode'],
    [{ timingToleranceMinutes: 0 }, 'timingToleranceMinutes'],
    [{ timingToleranceMinutes: 2.5 }, 'timingToleranceMinutes'],
    [{ version: 2 }, 'version'],
  ])('rejects %j', (patch, field) => {
    const r = configSchema.safeParse({ version: 1, timezone: 'Asia/Tokyo', readyAt: '08:00', ...patch });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]!.path[0]).toBe(field);
  });
  it('rejects model names with shell metacharacters', () => {
    const r = configSchema.safeParse({
      version: 1,
      timezone: 'Asia/Tokyo',
      readyAt: '08:00',
      providers: { claude: { enabled: true, model: 'haiku; rm -rf /' } },
    });
    expect(r.success).toBe(false);
  });
  it('resolves per-provider ready time', () => {
    const c = makeConfig({ providers: { claude: { enabled: true, readyAt: '09:00' }, codex: { enabled: true } } });
    expect(providerReadyAt(c, 'claude')).toBe('09:00');
    expect(providerReadyAt(c, 'codex')).toBe('08:00');
  });
});

describe('migrations', () => {
  it('migrates v0 configs', () => {
    const { config, migrated } = migrateConfig({ timezone: 'Asia/Tokyo', readyAt: '07:00', providers: ['codex'], toleranceMinutes: 5 });
    expect(migrated).toBe(true);
    const parsed = configSchema.parse(config);
    expect(parsed.providers.codex.enabled).toBe(true);
    expect(parsed.providers.claude.enabled).toBe(false);
    expect(parsed.timingToleranceMinutes).toBe(5);
  });
  it('leaves current configs alone', () => {
    expect(migrateConfig({ version: 1 }).migrated).toBe(false);
  });
  it('refuses configs from a newer version', () => {
    expect(() => migrateConfig({ version: 99 })).toThrow(/newer/);
  });
  it('refuses non-objects', () => {
    expect(() => migrateConfig([])).toThrow(/object/);
  });
});

describe('config store', () => {
  it('reports missing config', async () => {
    expect((await loadConfig(tmp.paths.configFile)).status).toBe('missing');
    await expect(requireConfig(tmp.paths.configFile)).rejects.toThrow(/aiws init/);
  });
  it('saves atomically with 0600 permissions and reloads', async () => {
    const c = makeConfig();
    await saveConfig(tmp.paths.configFile, c);
    const s = await stat(tmp.paths.configFile);
    expect(s.mode & 0o777).toBe(0o600);
    const loaded = await loadConfig(tmp.paths.configFile);
    expect(loaded).toMatchObject({ status: 'ok', config: c });
  });
  it('reports invalid JSON and schema errors', async () => {
    await mkdir(tmp.paths.configDir, { recursive: true });
    await writeFile(tmp.paths.configFile, '{ not json');
    expect((await loadConfig(tmp.paths.configFile)).status).toBe('invalid');
    await writeFile(tmp.paths.configFile, JSON.stringify({ version: 1, timezone: 'Asia/Tokyo', readyAt: '99:99' }));
    const r = await loadConfig(tmp.paths.configFile);
    expect(r.status).toBe('invalid');
    if (r.status === 'invalid') expect(r.error).toContain('readyAt');
  });
  it('persists migrated configs', async () => {
    await mkdir(tmp.paths.configDir, { recursive: true });
    await writeFile(tmp.paths.configFile, JSON.stringify({ timezone: 'Asia/Tokyo', readyAt: '07:00', providers: ['claude'] }));
    const r = await loadConfig(tmp.paths.configFile);
    expect(r).toMatchObject({ status: 'ok', migrated: true });
    expect(JSON.parse(await readFile(tmp.paths.configFile, 'utf8')).version).toBe(1);
  });
  it('leaves no temp files behind', async () => {
    await saveConfig(tmp.paths.configFile, makeConfig());
    await saveConfig(tmp.paths.configFile, makeConfig({ readyAt: '09:00' }));
    const { readdir } = await import('node:fs/promises');
    expect(await readdir(tmp.paths.configDir)).toEqual(['config.json']);
  });
});

describe('paths', () => {
  it('uses XDG-style defaults', () => {
    const p = resolvePaths({ HOME: '/Users/me' });
    expect(p.configFile).toBe('/Users/me/.config/aiws/config.json');
    expect(p.stateFile).toBe('/Users/me/.local/state/aiws/state.json');
    expect(p.logsDir).toBe('/Users/me/.local/state/aiws/logs');
    expect(p.launchAgentsDir).toBe(path.join('/Users/me', 'Library', 'LaunchAgents'));
  });
  it('honours XDG overrides', () => {
    const p = resolvePaths({ HOME: '/h', XDG_CONFIG_HOME: '/x/cfg', XDG_STATE_HOME: '/x/state' });
    expect(p.configFile).toBe('/x/cfg/aiws/config.json');
    expect(p.stateDir).toBe('/x/state/aiws');
  });
});
