import { describe, expect, it } from 'vitest';
import { decideTrigger, type DecisionInput } from '../src/scheduler/decision.js';
import { cycleForDate } from '../src/scheduler/window.js';
import { testCapabilities } from './helpers.js';

const cycle = cycleForDate({ year: 2026, month: 11, day: 22 }, { readyAt: '08:00', timezone: 'Asia/Kuala_Lumpur', windowMinutes: 300 });
const base = (o: Partial<DecisionInput> = {}): DecisionInput => ({
  cycle,
  timezone: 'Asia/Kuala_Lumpur',
  windowMinutes: 300,
  toleranceMinutes: 10,
  mode: 'conservative',
  capabilities: testCapabilities(),
  installed: true,
  auth: { state: 'authenticated' },
  window: { state: 'inactive', confidence: 'confirmed', source: 't' },
  ...o,
});
const min = (n: number) => n * 60000;

describe('decideTrigger', () => {
  it('triggers when the provider confirms no active window', () => {
    expect(decideTrigger(base())).toMatchObject({ action: 'trigger', code: 'no-active-window' });
  });
  it('skips when triggering is unsupported', () => {
    expect(decideTrigger(base({ capabilities: testCapabilities({ trigger: false }) })).code).toBe('unsupported');
  });
  it('skips when not installed', () => {
    expect(decideTrigger(base({ installed: false })).code).toBe('not-installed');
  });
  it('skips when not authenticated', () => {
    expect(decideTrigger(base({ auth: { state: 'unauthenticated' } })).code).toBe('not-authenticated');
  });
  it('proceeds when authentication is merely unknown', () => {
    expect(decideTrigger(base({ auth: { state: 'unknown' } })).action).toBe('trigger');
  });
  it('skips when an active window already ends near the ready time', () => {
    const resetsAt = new Date(cycle.readyAt.getTime() + min(5));
    expect(decideTrigger(base({ window: { state: 'active', confidence: 'confirmed', resetsAt, source: 't' } }))).toMatchObject({
      action: 'skip',
      code: 'already-aligned',
    });
  });
  it('skips when an active window ends far from the ready time', () => {
    const resetsAt = new Date(cycle.readyAt.getTime() - min(180));
    const d = decideTrigger(base({ window: { state: 'active', confidence: 'confirmed', resetsAt, source: 't' } }));
    expect(d).toMatchObject({ action: 'skip', code: 'active-window' });
    expect(d.reason).toContain('05:00');
  });
  it('skips unknown state in conservative mode', () => {
    expect(decideTrigger(base({ window: { state: 'unknown', confidence: 'unknown', source: 't' } }))).toMatchObject({
      action: 'skip',
      code: 'unknown-state-conservative',
    });
  });
  it('triggers unknown state only in best-effort mode', () => {
    expect(decideTrigger(base({ mode: 'best-effort', window: { state: 'unknown', confidence: 'unknown', source: 't' } }))).toMatchObject({
      action: 'trigger',
      code: 'unknown-state-best-effort',
    });
  });
  it('skips unknown state when aiws itself started a window that is still running', () => {
    const unknown = { state: 'unknown' as const, confidence: 'unknown' as const, source: 't' };
    const d = decideTrigger(
      base({ mode: 'best-effort', window: unknown, knownWindowEndsAt: new Date(cycle.triggerAt.getTime() + min(290)) }),
    );
    expect(d).toMatchObject({ action: 'skip', code: 'recent-trigger' });
    expect(d.reason).toContain('07:50');
    // 窓がトリガー時刻より前に終わっていれば送る
    expect(
      decideTrigger(base({ mode: 'best-effort', window: unknown, knownWindowEndsAt: new Date(cycle.triggerAt.getTime() - min(30)) }))
        .action,
    ).toBe('trigger');
  });
  it('lets a confirmed provider state win over the local record', () => {
    expect(decideTrigger(base({ knownWindowEndsAt: new Date(cycle.triggerAt.getTime() + min(60)) })).code).toBe('no-active-window');
  });
  it('does not treat an estimated "inactive" state as confirmed', () => {
    expect(decideTrigger(base({ window: { state: 'inactive', confidence: 'estimated', source: 't' } })).code).toBe(
      'unknown-state-conservative',
    );
  });
  it('skips when the provider reports a different window length', () => {
    expect(
      decideTrigger(base({ window: { state: 'inactive', confidence: 'confirmed', windowDurationMinutes: 240, source: 't' } })).code,
    ).toBe('window-duration-mismatch');
  });
});
