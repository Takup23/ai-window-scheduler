import { describe, expect, it } from 'vitest';
import { ClaudeProvider, CLAUDE_CAPABILITIES } from '../src/providers/claude.js';
import { CodexProvider, inspectCodexEvents, interpretCodexRateLimits } from '../src/providers/codex.js';
import type { ProviderDeps } from '../src/providers/types.js';
import { fakeExec } from './helpers.js';

const NOW = new Date('2026-11-21T19:00:00Z');
const DANGEROUS = [
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  'bypassPermissions',
  '--dangerously-bypass-approvals-and-sandbox',
  'danger-full-access',
  '--approve-for-me',
];

function deps(
  handler: Parameters<typeof fakeExec>[0],
  installed = true,
): { deps: ProviderDeps; calls: ReturnType<typeof fakeExec>['calls'] } {
  const { exec, calls } = fakeExec(handler);
  return { deps: { exec, which: async (cmd) => (installed ? `/opt/bin dir/${cmd}` : null), now: () => NOW }, calls };
}

describe('ClaudeProvider', () => {
  it('detects a missing executable', async () => {
    const { deps: d } = deps(() => ({}), false);
    const p = new ClaudeProvider(d);
    expect(await p.detectInstallation()).toBe(false);
    expect((await p.checkAuthentication()).state).toBe('unknown');
    expect(await p.planMinimalRequest({ cwd: '/tmp', timeoutMs: 1000 })).toBeNull();
    const r = await p.triggerMinimalRequest({ cwd: '/tmp', timeoutMs: 1000 });
    expect(r).toMatchObject({ ok: false, error: 'claude executable not found' });
  });

  it('reads version', async () => {
    const { deps: d } = deps(() => ({ stdout: '2.1.314 (Claude Code)\n' }));
    expect(await new ClaudeProvider(d).getInstallInfo()).toEqual({ installed: true, path: '/opt/bin dir/claude', version: '2.1.314' });
  });

  it('parses auth status without exposing account details', async () => {
    const { deps: d } = deps(() => ({
      stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'x@y.z', orgId: 'secret' }),
    }));
    const a = await new ClaudeProvider(d).checkAuthentication();
    expect(a).toEqual({ state: 'authenticated', method: 'claude.ai' });
    expect(JSON.stringify(a)).not.toContain('x@y.z');
  });

  it('reports logged-out and unparseable auth', async () => {
    expect((await new ClaudeProvider(deps(() => ({ code: 1, stdout: '{"loggedIn":false}' })).deps).checkAuthentication()).state).toBe(
      'unauthenticated',
    );
    expect((await new ClaudeProvider(deps(() => ({ stdout: 'garbage' })).deps).checkAuthentication()).state).toBe('unknown');
    expect((await new ClaudeProvider(deps(() => ({ code: null, timedOut: true })).deps).checkAuthentication()).state).toBe('unknown');
  });

  it('always reports the usage window as unknown (no supported query)', async () => {
    const w = await new ClaudeProvider(deps(() => ({})).deps).getUsageWindow();
    expect(w).toMatchObject({ state: 'unknown', confidence: 'unknown' });
    expect(w.usedPercent).toBeUndefined();
    expect(w.resetsAt).toBeUndefined();
    expect(CLAUDE_CAPABILITIES.usageWindow).toBe('none');
  });

  it('builds a safe non-interactive command', async () => {
    const plan = await new ClaudeProvider(deps(() => ({})).deps).planMinimalRequest({ cwd: '/s', timeoutMs: 60000 });
    expect(plan!.args.slice(0, 2)).toEqual(['-p', 'Reply with OK.']);
    expect(plan!.args).toEqual(
      expect.arrayContaining(['--tools', '', '--permission-mode', 'dontAsk', '--strict-mcp-config', '--no-session-persistence']),
    );
    for (const flag of DANGEROUS) expect(plan!.args).not.toContain(flag);
    expect(plan!.args[plan!.args.indexOf('--model') + 1]).toBe('haiku');
  });

  it('honours a configured model', async () => {
    const plan = await new ClaudeProvider(deps(() => ({})).deps).planMinimalRequest({ cwd: '/s', timeoutMs: 1, model: 'sonnet' });
    expect(plan!.args[plan!.args.indexOf('--model') + 1]).toBe('sonnet');
  });

  it('runs the trigger in the sandbox dir with a timeout', async () => {
    const { deps: d, calls } = deps(() => ({ stdout: JSON.stringify({ is_error: false, result: 'OK' }) }));
    const r = await new ClaudeProvider(d).triggerMinimalRequest({ cwd: '/sandbox', timeoutMs: 30000 });
    expect(r.ok).toBe(true);
    expect(calls[0]).toMatchObject({ file: '/opt/bin dir/claude', cwd: '/sandbox', timeoutMs: 30000 });
  });

  it.each([
    [{ code: 1, stdout: '' }, /exited with code 1/],
    [{ code: null, timedOut: true }, /timed out/],
    [{ code: null, spawnError: 'ENOENT' }, /failed to start/],
    [{ code: 0, stdout: JSON.stringify({ is_error: true, subtype: 'error_during_execution' }) }, /reported an error/],
  ])('handles failure %j', async (res, msg) => {
    const r = await new ClaudeProvider(deps(() => res).deps).triggerMinimalRequest({ cwd: '/s', timeoutMs: 1000 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(msg);
  });

  it('surfaces the error message from a real auth-failure result (observed with 2.1.314)', async () => {
    const stdout = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'Failed to authenticate: OAuth session expired and could not be refreshed',
      num_turns: 1,
      permission_denials: [],
    });
    const r = await new ClaudeProvider(deps(() => ({ code: 1, stdout })).deps).triggerMinimalRequest({ cwd: '/s', timeoutMs: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('claude exited with code 1: Failed to authenticate: OAuth session expired and could not be refreshed');
  });

  it('redacts and truncates error messages', async () => {
    const stdout = JSON.stringify({ is_error: true, result: `bad key sk-ant-ABCDEFGHIJKLMNOPQRSTUVWX ${'x'.repeat(500)}` });
    const r = await new ClaudeProvider(deps(() => ({ code: 0, stdout })).deps).triggerMinimalRequest({ cwd: '/s', timeoutMs: 1 });
    expect(r.error).not.toContain('sk-ant-ABCDEF');
    expect(r.error!.length).toBeLessThanOrEqual(200);
  });

  it('flags denied tool attempts as safeguard warnings', async () => {
    const r = await new ClaudeProvider(
      deps(() => ({ stdout: JSON.stringify({ is_error: false, permission_denials: [{}, {}] }) })).deps,
    ).triggerMinimalRequest({ cwd: '/s', timeoutMs: 1 });
    expect(r.safeguardWarnings[0]).toMatch(/2 tool call/);
  });
});

describe('CodexProvider', () => {
  it('parses login status', async () => {
    expect(await new CodexProvider(deps(() => ({ stdout: 'Logged in using ChatGPT\n' })).deps).checkAuthentication()).toEqual({
      state: 'authenticated',
      method: 'ChatGPT',
    });
    expect((await new CodexProvider(deps(() => ({ code: 1, stderr: 'Not logged in' })).deps).checkAuthentication()).state).toBe(
      'unauthenticated',
    );
    expect((await new CodexProvider(deps(() => ({ code: 0, stdout: '???' })).deps).checkAuthentication()).state).toBe('unknown');
    // 終了コード 0 でも "Not logged in" をログイン済みと誤判定しない
    expect((await new CodexProvider(deps(() => ({ code: 0, stdout: 'Not logged in\n' })).deps).checkAuthentication()).state).toBe(
      'unauthenticated',
    );
    expect((await new CodexProvider(deps(() => ({}), false).deps).checkAuthentication()).state).toBe('unknown');
  });

  it('reads the usage window via app-server', async () => {
    const reset = Math.floor(NOW.getTime() / 1000) + 3600;
    const p = new CodexProvider(deps(() => ({})).deps, async () => ({
      ok: true,
      data: { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: reset } } },
    }));
    const w = await p.getUsageWindow();
    expect(w).toMatchObject({ state: 'active', confidence: 'confirmed', usedPercent: 12, windowDurationMinutes: 300 });
    expect(w.resetsAt!.getTime()).toBe(reset * 1000);
  });

  it('returns unknown when app-server fails, with secrets redacted', async () => {
    const p = new CodexProvider(deps(() => ({})).deps, async () => ({ ok: false, error: 'boom Bearer abcdefghijklmnopqrstuv' }));
    const w = await p.getUsageWindow();
    expect(w).toMatchObject({ state: 'unknown', confidence: 'unknown' });
    expect(w.detail).not.toContain('abcdefghijklmnop');
  });

  it('returns unknown when not installed', async () => {
    expect((await new CodexProvider(deps(() => ({}), false).deps).getUsageWindow()).state).toBe('unknown');
  });

  it('builds a sandboxed command without bypass flags', async () => {
    const plan = await new CodexProvider(deps(() => ({})).deps).planMinimalRequest({ cwd: '/path with space', timeoutMs: 1 });
    expect(plan!.args[0]).toBe('exec');
    expect(plan!.args).toEqual(
      expect.arrayContaining([
        '--sandbox',
        'read-only',
        '--disable',
        'shell_tool',
        'unified_exec',
        '--ephemeral',
        '--ignore-user-config',
        '-C',
        '/path with space',
      ]),
    );
    expect(plan!.args[plan!.args.length - 1]).toBe('Reply with OK.');
    for (const flag of DANGEROUS) expect(plan!.args).not.toContain(flag);
    expect(plan!.args).not.toContain('--model');
  });

  it('reports trigger failures and tool-use attempts', async () => {
    const events = [
      JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } }),
      JSON.stringify({ type: 'turn.failed', error: { message: 'usage limit reached' } }),
    ].join('\n');
    const r = await new CodexProvider(deps(() => ({ code: 1, stdout: events })).deps).triggerMinimalRequest({ cwd: '/s', timeoutMs: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('usage limit reached');
    expect(r.safeguardWarnings).toEqual(['model attempted a command_execution action']);
  });

  it('handles timeouts', async () => {
    const r = await new CodexProvider(deps(() => ({ code: null, timedOut: true })).deps).triggerMinimalRequest({
      cwd: '/s',
      timeoutMs: 5000,
    });
    expect(r).toMatchObject({ ok: false, timedOut: true, error: 'timed out after 5s' });
  });

  it('succeeds on a clean run', async () => {
    const r = await new CodexProvider(deps(() => ({ stdout: '{"type":"turn.completed"}\n' })).deps).triggerMinimalRequest({
      cwd: '/s',
      timeoutMs: 1,
    });
    expect(r).toMatchObject({ ok: true, safeguardWarnings: [] });
  });
});

describe('interpretCodexRateLimits', () => {
  const sec = (d: Date) => Math.floor(d.getTime() / 1000);
  it('returns unknown without a primary window', () => {
    expect(interpretCodexRateLimits({}, NOW).state).toBe('unknown');
  });
  it('treats a past reset as inactive', () => {
    expect(interpretCodexRateLimits({ rateLimits: { primary: { usedPercent: 40, resetsAt: sec(NOW) - 60 } } }, NOW)).toMatchObject({
      state: 'inactive',
      confidence: 'confirmed',
    });
  });
  it('treats zero usage without reset time as inactive', () => {
    expect(interpretCodexRateLimits({ rateLimits: { primary: { usedPercent: 0, resetsAt: null } } }, NOW).state).toBe('inactive');
  });
  it('treats usage without reset time as unknown', () => {
    expect(interpretCodexRateLimits({ rateLimits: { primary: { usedPercent: 5 } } }, NOW).state).toBe('unknown');
  });
  it('does not guess when 0% used has a future reset', () => {
    expect(interpretCodexRateLimits({ rateLimits: { primary: { usedPercent: 0, resetsAt: sec(NOW) + 600 } } }, NOW)).toMatchObject({
      state: 'unknown',
      confidence: 'unknown',
    });
  });
});

describe('inspectCodexEvents', () => {
  it('ignores non-JSON lines and benign events', () => {
    expect(inspectCodexEvents('hello\n{"type":"item.completed","item":{"type":"agent_message"}}\n{bad')).toEqual({ warnings: [] });
  });
});
