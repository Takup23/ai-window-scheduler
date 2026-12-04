import { describe, expect, it } from 'vitest';
import { formatDays, parseDays, weekdayOf, WEEKDAYS } from '../src/config/days.js';

describe('parseDays', () => {
  it('parses aliases', () => {
    expect(parseDays('daily')).toEqual([...WEEKDAYS]);
    expect(parseDays('Weekdays')).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
    expect(parseDays('weekends')).toEqual(['sat', 'sun']);
  });
  it('parses lists, ranges and full names, sorted and de-duplicated', () => {
    expect(parseDays('mon-fri')).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
    expect(parseDays('fri, mon ,wed,mon')).toEqual(['mon', 'wed', 'fri']);
    expect(parseDays('Monday,Tuesday')).toEqual(['mon', 'tue']);
    expect(parseDays('fri-mon')).toEqual(['mon', 'fri', 'sat', 'sun']); // 週をまたぐ範囲
    expect(parseDays('mon-wed,sat')).toEqual(['mon', 'tue', 'wed', 'sat']);
  });
  it('rejects invalid input', () => {
    expect(() => parseDays('')).toThrow(/at least one day/);
    expect(() => parseDays('funday')).toThrow(/Unknown day/);
    expect(() => parseDays('mon-tue-wed')).toThrow(/Invalid day range/);
    expect(() => parseDays(',')).toThrow(/at least one day/);
  });
});

describe('formatDays / weekdayOf', () => {
  it('formats common sets', () => {
    expect(formatDays([...WEEKDAYS])).toBe('every day');
    expect(formatDays(['mon', 'tue', 'wed', 'thu', 'fri'])).toBe('weekdays (mon-fri)');
    expect(formatDays(['sat', 'sun'])).toBe('weekends (sat, sun)');
    expect(formatDays(['mon', 'wed'])).toBe('mon, wed');
  });
  it('computes the weekday of a calendar date', () => {
    expect(weekdayOf({ year: 2026, month: 11, day: 21 })).toBe('sat');
    expect(weekdayOf({ year: 2026, month: 11, day: 22 })).toBe('sun');
    expect(weekdayOf({ year: 2026, month: 11, day: 23 })).toBe('mon');
  });
});
