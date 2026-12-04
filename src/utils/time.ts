/**
 * タイムゾーン処理（外部ライブラリなし・Intl のみ使用）
 */

export interface HHmm {
  hour: number;
  minute: number;
}

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidHHmm(value: string): boolean {
  return HHMM_RE.test(value);
}

export function parseHHmm(value: string): HHmm {
  const m = HHMM_RE.exec(value);
  if (!m) throw new Error(`Invalid time "${value}". Use 24-hour HH:mm format, e.g. 08:00.`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function formatHHmm({ hour, minute }: HHmm): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function detectSystemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(tz, f);
  }
  return f;
}

/** ある瞬間の、指定タイムゾーンにおける壁時計の値 */
export function zonedParts(instant: Date, tz: string): ZonedParts {
  const out: Record<string, number> = {};
  for (const p of partsFormatter(tz).formatToParts(instant)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year!,
    month: out.month!,
    day: out.day!,
    hour: out.hour === 24 ? 0 : out.hour!,
    minute: out.minute!,
    second: out.second!,
  };
}

/** UTC からのオフセット（分）。例: Asia/Tokyo → +540 */
export function tzOffsetMinutes(instant: Date, tz: string): number {
  const p = zonedParts(instant, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60000);
}

/**
 * 指定タイムゾーンの壁時計時刻を瞬間（Date）に変換する。
 * - 夏時間開始で存在しない時刻（例 02:30）は、ギャップ分だけ後ろへずらす
 * - 夏時間終了で 2 回現れる時刻は、早い方を返す
 */
export function zonedTimeToInstant(date: { year: number; month: number; day: number }, time: HHmm, tz: string): Date {
  const utcGuess = Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute, 0);
  const halfDay = 12 * 60 * 60 * 1000;
  const offsets = new Set([
    tzOffsetMinutes(new Date(utcGuess - halfDay), tz),
    tzOffsetMinutes(new Date(utcGuess), tz),
    tzOffsetMinutes(new Date(utcGuess + halfDay), tz),
  ]);
  const valid: number[] = [];
  for (const off of offsets) {
    const candidate = utcGuess - off * 60000;
    const p = zonedParts(new Date(candidate), tz);
    if (p.year === date.year && p.month === date.month && p.day === date.day && p.hour === time.hour && p.minute === time.minute) {
      valid.push(candidate);
    }
  }
  if (valid.length > 0) return new Date(Math.min(...valid));
  // 存在しない時刻（夏時間ギャップ）: 変化前のオフセット（小さい方）で解釈して前方へずらす
  return new Date(utcGuess - Math.min(...offsets) * 60000);
}

/** カレンダー日付に n 日加算（タイムゾーン非依存） */
export function addCalendarDays(
  date: { year: number; month: number; day: number },
  days: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function formatDate(date: { year: number; month: number; day: number }): string {
  return `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

/** 指定タイムゾーンでの HH:mm 表示 */
export function formatInZone(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz);
  return formatHHmm({ hour: p.hour, minute: p.minute });
}

/** 指定タイムゾーンでの YYYY-MM-DD HH:mm 表示 */
export function formatDateTimeInZone(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz);
  return `${formatDate(p)} ${formatHHmm({ hour: p.hour, minute: p.minute })}`;
}
