import { describe, expect, it } from 'vitest';
import { createMacNotifier } from '../src/utils/notify.js';
import { fakeExec } from './helpers.js';

describe('createMacNotifier', () => {
  it('passes title and message as argv, not inside the AppleScript source', async () => {
    const { exec, calls } = fakeExec(() => ({}));
    await createMacNotifier(exec)('Title "x"', "Line 1\nit's `aiws logs`");
    expect(calls[0]!.file).toBe('/usr/bin/osascript');
    expect(calls[0]!.args.slice(-2)).toEqual(['Title "x"', "Line 1\nit's `aiws logs`"]);
    expect(calls[0]!.args.filter((a, i) => calls[0]!.args[i - 1] === '-e').join(' ')).not.toContain('aiws logs');
  });

  it('throws when osascript fails', async () => {
    await expect(createMacNotifier(fakeExec(() => ({ code: 1 })).exec)('t', 'm')).rejects.toThrow(/exited with code 1/);
    await expect(createMacNotifier(fakeExec(() => ({ code: null, spawnError: 'ENOENT' })).exec)('t', 'm')).rejects.toThrow(/ENOENT/);
  });
});
