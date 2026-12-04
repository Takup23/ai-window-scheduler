/**
 * 曜日指定（ready 時刻の日付の曜日。設定タイムゾーン基準）
 */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const FULL_NAMES: Record<Weekday, string> = {
  mon: 'monday',
  tue: 'tuesday',
  wed: 'wednesday',
  thu: 'thursday',
  fri: 'friday',
  sat: 'saturday',
  sun: 'sunday',
};

const ALIASES: Record<string, readonly Weekday[]> = {
  daily: WEEKDAYS,
  everyday: WEEKDAYS,
  all: WEEKDAYS,
  weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  weekends: ['sat', 'sun'],
};

export class DaysParseError extends Error {}

function parseDay(token: string): Weekday {
  const day = WEEKDAYS.find((d) => token === d || token === FULL_NAMES[d]);
  if (!day) throw new DaysParseError(`Unknown day "${token}". Use mon, tue, wed, thu, fri, sat or sun.`);
  return day;
}

/**
 * "mon-fri" / "mon,wed,fri" / "fri-mon"（週をまたぐ範囲）/ "weekdays" / "weekends" / "daily" を解釈する。
 * 結果は月曜始まりの順に並べ、重複を除く。
 */
export function parseDays(input: string): Weekday[] {
  const text = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!text) throw new DaysParseError('Specify at least one day (e.g. mon-fri or daily).');
  if (ALIASES[text]) return [...ALIASES[text]];
  const set = new Set<Weekday>();
  for (const part of text.split(',')) {
    if (!part) continue;
    const range = part.split('-');
    if (range.length === 1) {
      set.add(parseDay(part));
    } else if (range.length === 2) {
      let i = WEEKDAYS.indexOf(parseDay(range[0]!));
      const end = WEEKDAYS.indexOf(parseDay(range[1]!));
      for (;;) {
        set.add(WEEKDAYS[i]!);
        if (i === end) break;
        i = (i + 1) % WEEKDAYS.length;
      }
    } else {
      throw new DaysParseError(`Invalid day range "${part}". Use e.g. mon-fri.`);
    }
  }
  if (set.size === 0) throw new DaysParseError('Specify at least one day (e.g. mon-fri or daily).');
  return WEEKDAYS.filter((d) => set.has(d));
}

/** 表示用 */
export function formatDays(days: readonly Weekday[]): string {
  const set = new Set(days);
  if (WEEKDAYS.every((d) => set.has(d))) return 'every day';
  const key = WEEKDAYS.filter((d) => set.has(d)).join(',');
  if (key === 'mon,tue,wed,thu,fri') return 'weekdays (mon-fri)';
  if (key === 'sat,sun') return 'weekends (sat, sun)';
  return key.replace(/,/g, ', ');
}

/** カレンダー日付の曜日 */
export function weekdayOf(date: { year: number; month: number; day: number }): Weekday {
  const dow = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay(); // 0 = 日曜
  return WEEKDAYS[(dow + 6) % 7]!;
}
