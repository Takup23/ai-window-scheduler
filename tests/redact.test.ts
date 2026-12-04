import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { redact, redactValue } from '../src/utils/redact.js';
import { Logger, readLogs } from '../src/utils/logger.js';
import { makeTempPaths } from './helpers.js';

describe('redaction', () => {
  it.each([
    ['Authorization: Bearer abcdefghijklmnop1234', 'abcdefghijklmnop1234'],
    ['key sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV', 'sk-ant-api03'],
    ['openai sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX', 'sk-proj-ABCDEF'],
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'eyJhbGciOiJIUzI1NiJ9'],
    ['{"access_token": "abc123secretvalue"}', 'abc123secretvalue'],
    ['refresh_token=xyz987', 'xyz987'],
    ['user someone@example.com logged in', 'someone@example.com'],
    ['ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', 'ghp_ABCDEFGHIJ'],
  ])('removes secrets from %j', (input, secret) => {
    expect(redact(input)).not.toContain(secret);
  });
  it('keeps harmless text', () => {
    expect(redact('Minimal request completed in 2.1s (exit 0)')).toBe('Minimal request completed in 2.1s (exit 0)');
  });
  it('redacts sensitive keys in objects recursively', () => {
    const out = redactValue({ email: 'a@b.co', nested: { accessToken: 'x', ok: 'fine' }, list: ['sk-ant-ABCDEFGHIJKLMNOPQRS'] });
    expect(out).toEqual({ email: '[REDACTED]', nested: { accessToken: '[REDACTED]', ok: 'fine' }, list: ['[REDACTED_KEY]'] });
  });
});

describe('logger', () => {
  let tmp: Awaited<ReturnType<typeof makeTempPaths>>;
  beforeEach(async () => (tmp = await makeTempPaths()));
  afterEach(async () => tmp.cleanup());

  it('never writes secrets to disk', async () => {
    const logger = new Logger(tmp.paths.logFile);
    await logger.error('x', 'failed with Bearer abcdefghijklmnopqrstu for me@example.com', {
      data: { token: 'super-secret', email: 'me@example.com' },
    });
    const text = await readFile(tmp.paths.logFile, 'utf8');
    expect(text).not.toMatch(/abcdefghijklmnopqrstu|super-secret|me@example\.com/);
  });
  it('filters by provider and tails', async () => {
    const logger = new Logger(tmp.paths.logFile);
    for (let i = 0; i < 5; i++) await logger.info('e', `claude ${i}`, { provider: 'claude' });
    await logger.info('e', 'codex 0', { provider: 'codex' });
    await logger.debug('e', 'debug line', { provider: 'codex' });
    expect((await readLogs(tmp.paths.logFile, { provider: 'claude', tail: 2 })).map((e) => e.message)).toEqual(['claude 3', 'claude 4']);
    expect((await readLogs(tmp.paths.logFile, { provider: 'codex' })).map((e) => e.message)).toEqual(['codex 0']);
    expect((await readLogs(tmp.paths.logFile, { provider: 'codex', includeDebug: true })).length).toBe(2);
  });
  it('returns nothing when no log exists', async () => {
    expect(await readLogs(tmp.paths.logFile)).toEqual([]);
  });
});
