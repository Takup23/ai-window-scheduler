import type { TriggerMode } from '../config/schema.js';
import type { AuthStatus, ProviderCapabilities, UsageWindowStatus } from '../providers/types.js';
import { formatInZone } from '../utils/time.js';
import type { Cycle } from './window.js';

export type DecisionCode =
  | 'unsupported'
  | 'not-installed'
  | 'not-authenticated'
  | 'window-duration-mismatch'
  | 'already-aligned'
  | 'active-window'
  | 'no-active-window'
  | 'recent-trigger'
  | 'unknown-state-conservative'
  | 'unknown-state-best-effort';

export interface Decision {
  action: 'trigger' | 'skip';
  code: DecisionCode;
  reason: string;
}

export interface DecisionInput {
  cycle: Cycle;
  timezone: string;
  windowMinutes: number;
  toleranceMinutes: number;
  mode: TriggerMode;
  capabilities: ProviderCapabilities;
  installed: boolean;
  auth: AuthStatus;
  window: UsageWindowStatus;
  /**
   * aiws 自身の記録上、まだ続いているはずの窓の終了時刻（手動トリガー等による推定を含む）。
   * プロバイダが状態を報告できない場合に、自分で始めた窓へ重ねて送らないために使う。
   */
  knownWindowEndsAt?: Date;
}

/**
 * トリガー判定（純粋関数）。
 * 方針: 不要なリクエストを避けることを最優先し、状態が確認できない場合は
 * conservative モードでは送らない。
 * 同じサイクルの重複実行は、判定の前にエンジンが state（hasHandled）で防ぐ。
 */
export function decideTrigger(input: DecisionInput): Decision {
  const { cycle, timezone, window } = input;
  const tol = input.toleranceMinutes * 60000;
  const ready = formatInZone(cycle.readyAt, timezone);

  if (!input.capabilities.trigger) {
    return skip('unsupported', 'This provider does not support safe minimal-request triggering.');
  }
  if (!input.installed) return skip('not-installed', 'Provider CLI is not installed.');
  if (input.auth.state === 'unauthenticated') {
    return skip('not-authenticated', `Provider CLI is not logged in${input.auth.detail ? ` (${input.auth.detail})` : ''}.`);
  }
  if (
    window.confidence === 'confirmed' &&
    window.windowDurationMinutes !== undefined &&
    window.windowDurationMinutes !== input.windowMinutes
  ) {
    return skip(
      'window-duration-mismatch',
      `Provider reports a ${window.windowDurationMinutes}-minute window but aiws is scheduled for ${input.windowMinutes} minutes. Update aiws before relying on automatic triggers.`,
    );
  }

  if (window.state === 'active' && window.confidence === 'confirmed' && window.resetsAt) {
    const resetLabel = formatInZone(window.resetsAt, timezone);
    if (Math.abs(window.resetsAt.getTime() - cycle.readyAt.getTime()) <= tol) {
      return skip('already-aligned', `Current window already resets at ${resetLabel}, within tolerance of ${ready}.`);
    }
    return skip(
      'active-window',
      `A usage window is already active (resets at ${resetLabel}). A request now would not start a new window, so none was sent.`,
    );
  }

  if (window.state === 'inactive' && window.confidence === 'confirmed') {
    return trigger('no-active-window', `Provider confirms no active window; a new window should end near ${ready}.`);
  }

  // 状態不明
  if (input.knownWindowEndsAt && input.knownWindowEndsAt.getTime() > input.cycle.triggerAt.getTime() - tol) {
    return skip(
      'recent-trigger',
      `Usage-window state is unknown, but a request sent by aiws started a window that should last until ${formatInZone(input.knownWindowEndsAt, timezone)}. A request now would not start a new window, so none was sent.`,
    );
  }
  if (input.mode === 'best-effort') {
    return trigger(
      'unknown-state-best-effort',
      `Usage-window state is unknown (${window.detail ?? 'no data'}); best-effort mode is enabled, so a minimal request will be sent. Reset time is an estimate only.`,
    );
  }
  return skip(
    'unknown-state-conservative',
    `Usage-window state is unknown (${window.detail ?? 'no data'}); conservative mode skips uncertain triggers.`,
  );
}

function skip(code: DecisionCode, reason: string): Decision {
  return { action: 'skip', code, reason };
}
function trigger(code: DecisionCode, reason: string): Decision {
  return { action: 'trigger', code, reason };
}
