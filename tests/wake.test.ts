import { describe, expect, it } from 'vitest';
import { isSystemSleepDisabled, parseRepeatingWakeTimes, suggestedWakeCommand, uncoveredTriggerTimes } from '../src/scheduler/wake.js';

const SCHED = `Repeating power events:
  wakepoweron at 2:55AM every day
  sleep at 11:00PM weekdays only
Scheduled power events:
 [0]  wake at 12/05/2026 07:57:15 by 'com.apple.alarm'
`;

describe('pmset parsing', () => {
  it('reads repeating wake times only (not one-off events or sleep)', () => {
    expect(parseRepeatingWakeTimes(SCHED)).toEqual([{ hour: 2, minute: 55 }]);
  });
  it('handles 12 AM/PM and 24-hour times', () => {
    const t = 'Repeating power events:\n  wake at 12:10AM every day\n  wake at 12:30PM Monday\n  poweron at 18:05 every day\n';
    expect(parseRepeatingWakeTimes(t)).toEqual([
      { hour: 0, minute: 10 },
      { hour: 12, minute: 30 },
      { hour: 18, minute: 5 },
    ]);
  });
  it('returns nothing when no repeating events exist', () => {
    expect(parseRepeatingWakeTimes('')).toEqual([]);
    expect(parseRepeatingWakeTimes("Scheduled power events:\n [0]  wake at 12/05/2026 02:55:00 by 'x'\n")).toEqual([]);
  });
  it('detects disabled system sleep', () => {
    expect(isSystemSleepDisabled(' standby  0\n sleep                0 (sleep prevented by powerd)\n')).toBe(true);
    expect(isSystemSleepDisabled(' sleep                10\n displaysleep 0\n')).toBe(false);
  });
});

describe('wake coverage', () => {
  it('accepts wakes up to 30 minutes before (and at) the trigger, across midnight', () => {
    expect(uncoveredTriggerTimes([{ hour: 3, minute: 0 }], [{ hour: 2, minute: 55 }])).toEqual([]);
    expect(uncoveredTriggerTimes([{ hour: 3, minute: 0 }], [{ hour: 3, minute: 0 }])).toEqual([]);
    expect(uncoveredTriggerTimes([{ hour: 0, minute: 10 }], [{ hour: 23, minute: 50 }])).toEqual([]);
  });
  it('flags triggers without a nearby preceding wake', () => {
    const triggers = [
      { hour: 3, minute: 0 },
      { hour: 4, minute: 0 },
    ];
    expect(uncoveredTriggerTimes(triggers, [{ hour: 2, minute: 55 }])).toEqual([{ hour: 4, minute: 0 }]);
    expect(uncoveredTriggerTimes([{ hour: 3, minute: 0 }], [{ hour: 3, minute: 5 }])).toEqual([{ hour: 3, minute: 0 }]);
    expect(uncoveredTriggerTimes([{ hour: 3, minute: 0 }], [{ hour: 2, minute: 0 }])).toEqual([{ hour: 3, minute: 0 }]);
  });
  it('suggests a wake 5 minutes before the trigger', () => {
    expect(suggestedWakeCommand({ hour: 3, minute: 0 })).toBe('sudo pmset repeat wakeorpoweron MTWRFSU 02:55:00');
    expect(suggestedWakeCommand({ hour: 0, minute: 2 })).toBe('sudo pmset repeat wakeorpoweron MTWRFSU 23:57:00');
  });
});
