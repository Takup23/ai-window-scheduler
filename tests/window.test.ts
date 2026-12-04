import { describe, expect, it } from 'vitest';
import { classifyTiming, cycleForDate, launchdTriggerTimes, nextCycle, previousCycle } from '../src/scheduler/window.js';
import { formatDateTimeInZone, formatHHmm, formatInZone } from '../src/utils/time.js';

const KL = { readyAt: '08:00', timezone: 'Asia/Kuala_Lumpur', windowMinutes: 300 };

describe('cycle calculation', () => {
  it('computes 03:00 trigger for 08:00 ready with a 5-hour window', () => {
    const c = cycleForDate({ year: 2026, month: 11, day: 22 }, KL);
    expect(formatInZone(c.triggerAt, KL.timezone)).toBe('03:00');
    expect(formatInZone(c.readyAt, KL.timezone)).toBe('08:00');
    expect(c.key).toBe('2026-11-22@08:00/300m');
  });

  it('computes 04:30 trigger for 09:30 ready', () => {
    const c = cycleForDate({ year: 2026, month: 11, day: 22 }, { ...KL, readyAt: '09:30' });
    expect(formatInZone(c.triggerAt, KL.timezone)).toBe('04:30');
  });

  it('schedules across midnight (ready 02:00 → trigger 21:00 the previous day)', () => {
    const c = cycleForDate({ year: 2026, month: 11, day: 22 }, { ...KL, readyAt: '02:00' });
    expect(formatDateTimeInZone(c.triggerAt, KL.timezone)).toBe('2026-11-21 21:00');
  });

  it('keeps exactly five real hours across a DST spring-forward night', () => {
    const ny = { readyAt: '05:00', timezone: 'America/New_York', windowMinutes: 300 };
    const c = cycleForDate({ year: 2026, month: 3, day: 8 }, ny);
    expect(c.readyAt.getTime() - c.triggerAt.getTime()).toBe(300 * 60000);
    // 05:00 EDT の 5 時間前は前日 23:00 EST（壁時計では 6 時間差）
    expect(formatDateTimeInZone(c.triggerAt, ny.timezone)).toBe('2026-03-07 23:00');
  });

  it('keeps exactly five real hours across a DST fall-back night', () => {
    const ny = { readyAt: '05:00', timezone: 'America/New_York', windowMinutes: 300 };
    const c = cycleForDate({ year: 2026, month: 11, day: 1 }, ny);
    expect(c.readyAt.getTime() - c.triggerAt.getTime()).toBe(300 * 60000);
    expect(formatDateTimeInZone(c.triggerAt, ny.timezone)).toBe('2026-11-01 01:00');
  });

  it('supports non-5-hour windows', () => {
    const c = cycleForDate({ year: 2026, month: 11, day: 22 }, { ...KL, windowMinutes: 240 });
    expect(formatInZone(c.triggerAt, KL.timezone)).toBe('04:00');
  });
});

describe('timing classification', () => {
  const at = (iso: string) => new Date(iso);
  // KL 03:00 = 2026-11-21T19:00Z
  it('is due exactly at the trigger time', () => {
    const t = classifyTiming(at('2026-11-21T19:00:00Z'), KL, 10);
    expect(t.kind).toBe('due');
  });
  it('is due within tolerance', () => {
    expect(classifyTiming(at('2026-11-21T19:09:59Z'), KL, 10).kind).toBe('due');
    expect(classifyTiming(at('2026-11-21T18:50:00Z'), KL, 10).kind).toBe('due');
  });
  it('is missed after tolerance but before ready time', () => {
    const t = classifyTiming(at('2026-11-21T19:11:00Z'), KL, 10);
    expect(t.kind).toBe('missed');
    if (t.kind === 'missed') expect(Math.round(t.lateByMs / 60000)).toBe(11);
  });
  it('is not due after the ready time has passed (never sends late)', () => {
    const t = classifyTiming(at('2026-11-22T01:00:00Z'), KL, 10); // KL 09:00
    expect(t.kind).toBe('not-due');
    if (t.kind === 'not-due') expect(formatDateTimeInZone(t.next.triggerAt, KL.timezone)).toBe('2026-11-23 03:00');
  });
  it('is not due well before the trigger', () => {
    expect(classifyTiming(at('2026-11-21T10:00:00Z'), KL, 10).kind).toBe('not-due');
  });
  it('handles midnight-crossing schedules', () => {
    const p = { ...KL, readyAt: '02:00' };
    // KL 21:00 on 11-21 = 13:00Z — trigger for the 11-22 cycle
    const t = classifyTiming(at('2026-11-21T13:00:00Z'), p, 10);
    expect(t.kind).toBe('due');
    if (t.kind === 'due') expect(t.cycle.date).toBe('2026-11-22');
  });
  it('finds next and previous cycles', () => {
    const now = at('2026-11-21T12:00:00Z');
    expect(formatDateTimeInZone(nextCycle(now, KL).triggerAt, KL.timezone)).toBe('2026-11-22 03:00');
    expect(formatDateTimeInZone(previousCycle(now, KL)!.triggerAt, KL.timezone)).toBe('2026-11-21 03:00');
  });
});

describe('day-of-week filter', () => {
  const at = (iso: string) => new Date(iso);
  const weekdays = { ...KL, days: ['mon', 'tue', 'wed', 'thu', 'fri'] as const };

  it('skips off days for next and previous cycles', () => {
    const satNoon = at('2026-11-21T04:00:00Z'); // KL 土曜 12:00
    expect(formatDateTimeInZone(nextCycle(satNoon, weekdays).triggerAt, KL.timezone)).toBe('2026-11-23 03:00');
    expect(formatDateTimeInZone(previousCycle(satNoon, weekdays)!.triggerAt, KL.timezone)).toBe('2026-11-20 03:00');
  });

  it('treats an off-day trigger time as not due (never missed)', () => {
    const sun0300 = at('2026-11-21T19:00:00Z'); // KL 日曜 03:00
    expect(classifyTiming(sun0300, weekdays, 10)).toMatchObject({ kind: 'not-due' });
    expect(classifyTiming(at('2026-11-21T21:00:00Z'), weekdays, 10).kind).toBe('not-due');
  });

  it('uses the weekday of the ready date, even when the trigger is on the previous day', () => {
    // 月曜 02:00 に使いたい → 日曜 21:00 にトリガー
    const p = { ...KL, readyAt: '02:00', days: ['mon'] as const };
    const t = classifyTiming(at('2026-11-22T13:00:00Z'), p, 10); // KL 日曜 21:00
    expect(t.kind).toBe('due');
    expect(t.kind === 'due' && t.cycle.date).toBe('2026-11-23');
  });

  it('only registers launchd times for active days', () => {
    expect(launchdTriggerTimes(at('2026-11-21T00:00:00Z'), weekdays, 'Asia/Kuala_Lumpur').map(formatHHmm)).toEqual(['03:00']);
  });
});

describe('launchd trigger times', () => {
  it('returns a single time when config and system zones match without DST', () => {
    const times = launchdTriggerTimes(new Date('2026-11-21T00:00:00Z'), KL, 'Asia/Kuala_Lumpur');
    expect(times.map(formatHHmm)).toEqual(['03:00']);
  });
  it('returns local-system equivalents when zones differ', () => {
    const times = launchdTriggerTimes(new Date('2026-11-21T00:00:00Z'), KL, 'Asia/Tokyo');
    expect(times.map(formatHHmm)).toEqual(['04:00']);
  });
  it('covers both DST variants when the target zone observes DST', () => {
    const ny = { readyAt: '08:00', timezone: 'America/New_York', windowMinutes: 300 };
    const times = launchdTriggerTimes(new Date('2026-01-01T00:00:00Z'), ny, 'Asia/Tokyo');
    // NY 03:00 EST = 17:00 JST, NY 03:00 EDT = 16:00 JST
    expect(times.map(formatHHmm)).toEqual(['16:00', '17:00']);
  });
});
