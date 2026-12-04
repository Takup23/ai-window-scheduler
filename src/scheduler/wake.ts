import { formatHHmm, type HHmm } from '../utils/time.js';

/**
 * macOS の電源スケジュール（pmset）の解析。
 * launchd はスリープ中の Mac を起こさないため、トリガー時刻の少し前に
 * 定期起床（`pmset repeat wake…`）が設定されているかを doctor で確認する。
 */

/** トリガー時刻の何分前までの起床を「間に合う」とみなすか */
export const WAKE_LEAD_MINUTES = 30;

/**
 * `pmset -g sched` の "Repeating power events:" 節から起床時刻を取り出す。
 * 例: "  wakepoweron at 2:55AM every day" / "  wake at 6:00AM weekdays only"
 * 曜日指定は解析しない（時刻のみ）。
 */
export function parseRepeatingWakeTimes(text: string): HHmm[] {
  const out: HHmm[] = [];
  let inRepeating = false;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      inRepeating = /^Repeating power events/i.test(line);
      continue;
    }
    if (!inRepeating) continue;
    const m = /\b(?:wake|wakepoweron|poweron)\b.*?\bat\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i.exec(line);
    if (!m) continue;
    let hour = Number(m[1]);
    const minute = Number(m[2]);
    const ampm = m[3]?.toUpperCase();
    if (ampm === 'AM' && hour === 12) hour = 0;
    if (ampm === 'PM' && hour !== 12) hour += 12;
    if (hour < 24 && minute < 60) out.push({ hour, minute });
  }
  return out;
}

/** `pmset -g` でシステムスリープが無効（sleep 0）か */
export function isSystemSleepDisabled(text: string): boolean {
  return /^\s*sleep\s+0\b/m.test(text);
}

/** 各トリガー時刻の直前（WAKE_LEAD_MINUTES 以内、当該時刻を含む）に起床予定がないものを返す */
export function uncoveredTriggerTimes(triggers: HHmm[], wakes: HHmm[], leadMinutes = WAKE_LEAD_MINUTES): HHmm[] {
  const toMin = (t: HHmm) => t.hour * 60 + t.minute;
  return triggers.filter(
    (t) =>
      !wakes.some((w) => {
        const before = (toMin(t) - toMin(w) + 1440) % 1440; // 日付をまたぐ場合も考慮
        return before <= leadMinutes;
      }),
  );
}

/** 推奨する pmset コマンド（トリガーの 5 分前に毎日起床） */
export function suggestedWakeCommand(trigger: HHmm): string {
  const m = (trigger.hour * 60 + trigger.minute - 5 + 1440) % 1440;
  return `sudo pmset repeat wakeorpoweron MTWRFSU ${formatHHmm({ hour: Math.floor(m / 60), minute: m % 60 })}:00`;
}
