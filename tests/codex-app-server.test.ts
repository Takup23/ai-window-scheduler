import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { readCodexRateLimits } from '../src/providers/codex-app-server.js';
import { createProviders } from '../src/providers/registry.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url));

afterEach(() => {
  delete process.env.FAKE_CODEX_MODE;
  delete process.env.FAKE_CODEX_PIDFILE;
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('readCodexRateLimits (JSON-RPC over stdio)', () => {
  it('performs initialize → account/rateLimits/read', async () => {
    const r = await readCodexRateLimits(FAKE, 5000);
    expect(r).toEqual({ ok: true, data: { rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1795265514 } } } });
  });
  it.each([
    ['init-error', /initialize failed: bad init/],
    ['read-error', /rateLimits\/read failed: not logged in/],
    ['exit', /exited before responding/],
  ])('handles %s', async (mode, msg) => {
    process.env.FAKE_CODEX_MODE = mode;
    const r = await readCodexRateLimits(FAKE, 5000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(msg);
  });
  it('times out when the server never answers', async () => {
    process.env.FAKE_CODEX_MODE = 'hang';
    const r = await readCodexRateLimits(FAKE, 300);
    expect(r).toEqual({ ok: false, error: 'codex app-server timed out' });
  });
  it('force-kills a server that ignores SIGTERM', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aiws-codex-'));
    process.env.FAKE_CODEX_MODE = 'ignore-term';
    process.env.FAKE_CODEX_PIDFILE = path.join(dir, 'pid');
    try {
      const r = await readCodexRateLimits(FAKE, 500, 200);
      expect(r).toEqual({ ok: false, error: 'codex app-server timed out' });
      const pid = Number(await readFile(process.env.FAKE_CODEX_PIDFILE, 'utf8'));
      const deadline = Date.now() + 3000;
      while (alive(pid) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 50));
      expect(alive(pid)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('reports a missing executable', async () => {
    const r = await readCodexRateLimits('/nonexistent/codex', 1000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/failed to start/);
  });
});

describe('registry', () => {
  it('creates both providers', () => {
    const p = createProviders();
    expect(p.claude.displayName).toBe('Claude Code');
    expect(p.codex.displayName).toBe('Codex CLI');
  });
});
