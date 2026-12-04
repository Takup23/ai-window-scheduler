import { weekdayOf, type Weekday } from '../config/days.js';
import { addCalendarDays, formatDate, formatHHmm, parseHHmm, zonedParts, zonedTimeToInstant, type HHmm } from '../utils/time.js';

/**
 * 1 日分のスケジュール単位。
 * readyAt（利用開始したい時刻）から窓の長さを引いた瞬間が triggerAt。
 * 実時間で計算するため、夏時間の切り替え日でも窓の長さは正確に保たれる。
 */
export interface Cycle {
  /** ready 時刻の日付（設定タイムゾーン基準, YYYY-MM-DD） */
  date: string;
  readyAt: Date;
  triggerAt: Date;
  /** 重複実行防止用のキー */
  key: string;
}

export interface CycleParams {
  readyAt: string; // HH:mm
  timezone: string;
  windowMinutes: number;
  /** トリガーする曜日（ready 日付の曜日）。未指定なら毎日 */
  days?: readonly Weekday[];
}

/** その日付（ready 日付）がトリガー対象の曜日か */
export function isActiveDate(date: { year: number; month: number; day: number }, params: CycleParams): boolean {
  return !params.days || params.days.includes(weekdayOf(date));
}

export function cycleForDate(date: { year: number; month: number; day: number }, params: CycleParams): Cycle {
  const ready = zonedTimeToInstant(date, parseHHmm(params.readyAt), params.timezone);
  const trigger = new Date(ready.getTime() - params.windowMinutes * 60000);
  const dateStr = formatDate(date);
  return {
    date: dateStr,
    readyAt: ready,
    triggerAt: trigger,
    key: `${dateStr}@${params.readyAt}/${params.windowMinutes}m`,
  };
}

/**
 * now 付近（7 日前〜8 日後）の、対象曜日のサイクル一覧（triggerAt 昇順）。
 * 曜日指定で間が空いても前後のサイクルが必ず含まれる範囲を取る。
 */
export function nearbyCycles(now: Date, params: CycleParams): Cycle[] {
  const today = zonedParts(now, params.timezone);
  const cycles: Cycle[] = [];
  for (let offset = -7; offset <= 8; offset++) {
    const date = addCalendarDays(today, offset);
    if (isActiveDate(date, params)) cycles.push(cycleForDate(date, params));
  }
  return cycles.sort((a, b) => a.triggerAt.getTime() - b.triggerAt.getTime());
}

export type CycleTiming =
  { kind: 'due'; cycle: Cycle; lateByMs: number } | { kind: 'missed'; cycle: Cycle; lateByMs: number } | { kind: 'not-due'; next: Cycle };

/**
 * 現在時刻がどのサイクルに対して「実行すべき時刻」か判定する。
 * - due: triggerAt ± tolerance の範囲内
 * - missed: triggerAt + tolerance を過ぎたが readyAt 前（スリープ復帰後の遅延実行など）
 *           → 遅れて送ると窓が readyAt より後にずれるため実行しない
 * - not-due: それ以外
 */
export function classifyTiming(now: Date, params: CycleParams, toleranceMinutes: number): CycleTiming {
  const tol = toleranceMinutes * 60000;
  const t = now.getTime();
  const cycles = nearbyCycles(now, params);
  for (const cycle of cycles) {
    const diff = t - cycle.triggerAt.getTime();
    if (Math.abs(diff) <= tol) return { kind: 'due', cycle, lateByMs: diff };
  }
  for (const cycle of cycles) {
    if (t > cycle.triggerAt.getTime() + tol && t < cycle.readyAt.getTime()) {
      return { kind: 'missed', cycle, lateByMs: t - cycle.triggerAt.getTime() };
    }
  }
  const next = cycles.find((c) => c.triggerAt.getTime() > t) ?? cycles[cycles.length - 1]!;
  return { kind: 'not-due', next };
}

/** 次に到来するサイクル */
export function nextCycle(now: Date, params: CycleParams): Cycle {
  const cycles = nearbyCycles(now, params);
  return cycles.find((c) => c.triggerAt.getTime() > now.getTime()) ?? cycles[cycles.length - 1]!;
}

/** 直近で triggerAt を過ぎたサイクル */
export function previousCycle(now: Date, params: CycleParams): Cycle | undefined {
  const cycles = nearbyCycles(now, params).filter((c) => c.triggerAt.getTime() <= now.getTime());
  return cycles[cycles.length - 1];
}

/**
 * launchd の StartCalendarInterval 用に、トリガー時刻を「システムのローカル時刻」で列挙する。
 * 夏時間や設定タイムゾーンとシステムタイムゾーンの差によって壁時計の時刻が
 * 変わり得るため、今後 days 日分を走査して重複のない時刻集合を返す。
 * 実行時にはエンジンが ±tolerance で再判定するので、余分な起動は何もせず終了する。
 */
export function launchdTriggerTimes(now: Date, params: CycleParams, systemTimeZone: string, days = 400): HHmm[] {
  const start = zonedParts(now, params.timezone);
  const seen = new Map<string, HHmm>();
  for (let i = 0; i < days; i++) {
    const date = addCalendarDays(start, i);
    if (!isActiveDate(date, params)) continue;
    const cycle = cycleForDate(date, params);
    const p = zonedParts(cycle.triggerAt, systemTimeZone);
    const hm = { hour: p.hour, minute: p.minute };
    seen.set(formatHHmm(hm), hm);
  }
  return [...seen.values()].sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
}
