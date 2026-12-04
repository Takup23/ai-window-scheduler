import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  formatInZone,
  isValidHHmm,
  isValidTimeZone,
  parseHHmm,
  tzOffsetMinutes,
  zonedParts,
  zonedTimeToInstant,
} from '../src/utils/time.js';

describe('HH:mm parsing', () => {
  it.each(['00:00', '08:00', '09:30', '23:59'])('accepts %s', (v) => expect(isValidHHmm(v)).toBe(true));
  it.each(['24:00', '8:00', '08:60', '0800', '', '08:00 ', 'ab:cd'])('rejects %j', (v) => expect(isValidHHmm(v)).toBe(false));
  it('parses values', () => expect(parseHHmm('09:30')).toEqual({ hour: 9, minute: 30 }));
  it('throws on invalid', () => expect(() => parseHHmm('25:00')).toThrow(/HH:mm/));
});

describe('time zones', () => {
  it('validates IANA names', () => {
    expect(isValidTimeZone('Asia/Kuala_Lumpur')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('computes offsets', () => {
    const d = new Date('2026-01-15T00:00:00Z');
    expect(tzOffsetMinutes(d, 'Asia/Tokyo')).toBe(540);
    expect(tzOffsetMinutes(d, 'Asia/Kuala_Lumpur')).toBe(480);
    expect(tzOffsetMinutes(d, 'America/New_York')).toBe(-300);
    expect(tzOffsetMinutes(new Date('2026-07-15T00:00:00Z'), 'America/New_York')).toBe(-240);
    expect(tzOffsetMinutes(d, 'Asia/Kolkata')).toBe(330);
  });

  it('converts wall-clock time to an instant', () => {
    const i = zonedTimeToInstant({ year: 2026, month: 11, day: 22 }, { hour: 8, minute: 0 }, 'Asia/Kuala_Lumpur');
    expect(i.toISOString()).toBe('2026-11-22T00:00:00.000Z');
    expect(formatInZone(i, 'Asia/Kuala_Lumpur')).toBe('08:00');
  });

  it('shifts non-existent DST-gap times forward', () => {
    // 2026-03-08 02:30 は New York に存在しない（02:00 → 03:00）
    const i = zonedTimeToInstant({ year: 2026, month: 3, day: 8 }, { hour: 2, minute: 30 }, 'America/New_York');
    expect(formatInZone(i, 'America/New_York')).toBe('03:30');
    expect(i.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('picks the earlier instant for ambiguous DST-overlap times', () => {
    // 2026-11-01 01:30 は New York で 2 回ある（EDT と EST）
    const i = zonedTimeToInstant({ year: 2026, month: 11, day: 1 }, { hour: 1, minute: 30 }, 'America/New_York');
    expect(i.toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('handles southern-hemisphere DST (Australia/Sydney)', () => {
    // 2026-10-04 02:30 は Sydney に存在しない
    const i = zonedTimeToInstant({ year: 2026, month: 10, day: 4 }, { hour: 2, minute: 30 }, 'Australia/Sydney');
    expect(formatInZone(i, 'Australia/Sydney')).toBe('03:30');
  });

  it('adds calendar days across month and year boundaries', () => {
    expect(addCalendarDays({ year: 2026, month: 12, day: 31 }, 1)).toEqual({ year: 2027, month: 1, day: 1 });
    expect(addCalendarDays({ year: 2028, month: 3, day: 1 }, -1)).toEqual({ year: 2028, month: 2, day: 29 });
  });

  it('reads zoned parts', () => {
    expect(zonedParts(new Date('2026-11-21T16:30:00Z'), 'Asia/Tokyo')).toMatchObject({
      year: 2026,
      month: 11,
      day: 22,
      hour: 1,
      minute: 30,
    });
  });
});
