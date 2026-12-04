import { mkdir } from 'node:fs/promises';
import type { AiwsPaths } from '../config/paths.js';
import { PROVIDER_IDS, providerReadyAt, type AiwsConfig, type ProviderId } from '../config/schema.js';
import { loadConfig } from '../config/store.js';
import type { AIProvider, TriggerResult, UsageWindowStatus } from '../providers/types.js';
import type { Logger } from '../utils/logger.js';
import type { NotifyFn } from '../utils/notify.js';
import { formatDateTimeInZone, formatInZone } from '../utils/time.js';
import { decideTrigger, type Decision } from './decision.js';
import { acquireLock } from './lock.js';
import { addRecord, hasHandled, loadState, saveState, setObservedWindow, type AiwsState } from './state.js';
import { classifyTiming, type CycleParams } from './window.js';

export interface EngineDeps {
  paths: AiwsPaths;
  providers: Record<ProviderId, AIProvider>;
  logger: Logger;
  now: () => Date;
  /** true の場合はプロバイダに接続せず計画のみ記録する */
  dryRun?: boolean;
  /** 再試行前の待機（テストで差し替える） */
  sleep?: (ms: number) => Promise<void>;
  /** 失敗・取りこぼしの通知（未指定なら通知しない） */
  notify?: NotifyFn;
}

/** 失敗時に 1 回だけ再試行するまでの待ち時間 */
export const RETRY_DELAY_MS = 30_000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ProviderRunResult {
  provider: ProviderId;
  outcome: 'not-due' | 'missed' | 'skipped' | 'triggered' | 'failed' | 'dry-run' | 'duplicate' | 'error';
  message: string;
  /** 今回新たに発生した、ユーザーに知らせるべき結果（失敗・新規の取りこぼし・予期しないエラー） */
  alert?: boolean;
}

export interface RunSummary {
  status: 'ok' | 'not-configured' | 'disabled' | 'locked' | 'error';
  message: string;
  results: ProviderRunResult[];
}

export function cycleParams(config: AiwsConfig, provider: AIProvider): CycleParams {
  return {
    readyAt: providerReadyAt(config, provider.id),
    timezone: config.timezone,
    windowMinutes: provider.capabilities.windowMinutes,
    days: config.days,
  };
}

/**
 * launchd から呼ばれるスケジュール実行。
 * 1. 設定読込 → 2. 有効か確認 → 3. ロック → 4. 各プロバイダについて
 *    時刻判定 / 重複確認 / インストール・認証確認 / 使用量窓確認 / 判定 / 実行 / 記録
 */
export async function runScheduled(deps: EngineDeps): Promise<RunSummary> {
  const { logger, paths } = deps;
  const loaded = await loadConfig(paths.configFile);
  if (loaded.status === 'missing') {
    await logger.warn('run.not-configured', 'Scheduled run skipped: no configuration found.');
    return { status: 'not-configured', message: 'Not configured. Run `aiws init`.', results: [] };
  }
  if (loaded.status === 'invalid') {
    await logger.error('run.invalid-config', `Scheduled run skipped: ${loaded.error}`);
    return { status: 'error', message: loaded.error, results: [] };
  }
  const config = loaded.config;
  if (!config.enabled) {
    await logger.info('run.disabled', 'Scheduled run skipped: automatic scheduling is disabled.');
    return { status: 'disabled', message: 'Automatic scheduling is disabled.', results: [] };
  }

  const lock = await acquireLock(paths.lockFile);
  if (!lock) {
    await logger.warn('run.locked', 'Another aiws run is in progress; this run was skipped.');
    return { status: 'locked', message: 'Another aiws run is in progress.', results: [] };
  }
  try {
    const state = await loadState(paths.stateFile, {
      onCorrupt: (msg) => logger.warn('state.corrupt', msg),
    });
    const results: ProviderRunResult[] = [];
    for (const id of PROVIDER_IDS) {
      if (!config.providers[id].enabled) continue;
      // 1 つのプロバイダの例外で他プロバイダの記録を失わないよう、個別に捕捉して都度保存する
      try {
        results.push(await runProvider(deps, config, state, deps.providers[id]));
      } catch (err) {
        const msg = `Unexpected error: ${(err as Error).message}`;
        await logger.error('run.provider-error', msg, { provider: id }).catch(() => {});
        results.push({ provider: id, outcome: 'error', message: msg, alert: true });
      }
      await saveState(paths.stateFile, state);
    }
    const acted = results.filter((r) => r.outcome !== 'not-due' && r.outcome !== 'duplicate');
    if (acted.length > 0) {
      state.lastRun = {
        at: deps.now().toISOString(),
        kind: 'scheduled',
        summary: acted.map((r) => `${r.provider}:${r.outcome}`).join(', '),
      };
    }
    await saveState(paths.stateFile, state);
    if (config.notifications && !deps.dryRun) await notifyAlerts(deps, results);
    return { status: 'ok', message: acted.length ? 'Run complete.' : 'Nothing due.', results };
  } catch (err) {
    await logger.error('run.error', `Scheduled run failed: ${(err as Error).message}`);
    return { status: 'error', message: (err as Error).message, results: [] };
  } finally {
    await lock.release();
  }
}

async function runProvider(deps: EngineDeps, config: AiwsConfig, state: AiwsState, provider: AIProvider): Promise<ProviderRunResult> {
  const { logger } = deps;
  const now = deps.now();
  const params = cycleParams(config, provider);
  const timing = classifyTiming(now, params, config.timingToleranceMinutes);
  const id = provider.id;

  if (timing.kind === 'not-due') {
    const msg = `Not due; next trigger ${formatDateTimeInZone(timing.next.triggerAt, config.timezone)}.`;
    await logger.debug('run.not-due', msg, { provider: id });
    return { provider: id, outcome: 'not-due', message: msg };
  }

  const cycle = timing.cycle;
  if (timing.kind === 'missed') {
    const lateMin = Math.round(timing.lateByMs / 60000);
    const msg = `Missed trigger for ${cycle.date} (scheduled ${formatInZone(cycle.triggerAt, config.timezone)}, now ${lateMin} min late — the Mac was probably asleep or off). No delayed request was sent because the window would end after ${formatInZone(cycle.readyAt, config.timezone)}.`;
    if (!hasHandled(state, id, cycle.key)) {
      addRecord(state, id, { cycleKey: cycle.key, at: now.toISOString(), outcome: 'missed', reason: msg });
      await logger.warn('run.missed', msg, { provider: id });
      return { provider: id, outcome: 'missed', message: msg, alert: true };
    }
    return { provider: id, outcome: 'missed', message: msg };
  }

  // due
  if (hasHandled(state, id, cycle.key)) {
    const msg = `Cycle ${cycle.key} was already handled; skipping duplicate run.`;
    await logger.debug('run.duplicate', msg, { provider: id });
    return { provider: id, outcome: 'duplicate', message: msg };
  }

  const installed = await provider.detectInstallation();
  const auth = installed ? await provider.checkAuthentication() : { state: 'unknown' as const };
  const window: UsageWindowStatus = installed
    ? await provider.getUsageWindow()
    : { state: 'unknown', confidence: 'unknown', source: 'none', detail: 'not installed' };

  const decision = decideTrigger({
    cycle,
    timezone: config.timezone,
    windowMinutes: params.windowMinutes,
    toleranceMinutes: config.timingToleranceMinutes,
    mode: config.triggerMode,
    capabilities: provider.capabilities,
    installed,
    auth,
    window,
    ...knownWindowEnd(state, id, now),
  });

  await logger.info('run.decision', decision.reason, {
    provider: id,
    data: { cycle: cycle.key, action: decision.action, code: decision.code, windowState: window.state, confidence: window.confidence },
  });

  if (window.confidence === 'confirmed' && window.resetsAt) {
    setObservedWindow(state, id, {
      resetsAt: window.resetsAt.toISOString(),
      confidence: 'confirmed',
      source: window.source,
      observedAt: now.toISOString(),
    });
  }

  if (decision.action === 'skip') {
    addRecord(state, id, {
      cycleKey: cycle.key,
      at: now.toISOString(),
      outcome: 'skipped',
      reason: `${decision.code}: ${decision.reason}`,
    });
    return { provider: id, outcome: 'skipped', message: decision.reason };
  }

  if (deps.dryRun) {
    const msg = `[dry-run] Would send a minimal request: ${decision.reason}`;
    await logger.info('run.dry-run', msg, { provider: id });
    return { provider: id, outcome: 'dry-run', message: msg };
  }

  let result = await executeTrigger(deps, config, provider);
  await recordTriggerResult(deps, config, state, provider, cycle.key, decision, result, false, cycle.readyAt);
  if (!result.ok && (await shouldRetry(deps, config, provider, cycle.triggerAt))) {
    await logger.info('trigger.retry', 'Retrying the minimal request once.', { provider: id });
    result = await executeTrigger(deps, config, provider);
    await recordTriggerResult(deps, config, state, provider, cycle.key, decision, result, false, cycle.readyAt);
  }
  return {
    provider: id,
    outcome: result.ok ? 'triggered' : 'failed',
    message: result.ok ? `Minimal request sent (${decision.code}).` : `Trigger failed: ${result.error}`,
    ...(result.ok ? {} : { alert: true }),
  };
}

const ALERT_LABEL: Partial<Record<ProviderRunResult['outcome'], string>> = {
  failed: 'request failed',
  missed: 'trigger missed (Mac asleep or off?)',
  error: 'unexpected error',
};

/** 今回の実行で新たに起きた失敗・取りこぼしを 1 件の通知にまとめて送る。通知の失敗で実行は止めない */
async function notifyAlerts(deps: EngineDeps, results: ProviderRunResult[]): Promise<void> {
  const alerts = results.filter((r) => r.alert);
  if (alerts.length === 0 || !deps.notify) return;
  const lines = alerts.map((r) => `${deps.providers[r.provider].displayName}: ${ALERT_LABEL[r.outcome] ?? r.outcome}`);
  const message = `${lines.join('\n')}\nRun \`aiws logs\` for details.`;
  try {
    await deps.notify('AI Window Scheduler', message);
    await deps.logger.info('notify.sent', `Notification sent: ${lines.join('; ')}`);
  } catch (err) {
    await deps.logger.warn('notify.failed', `Could not show a notification: ${(err as Error).message}`);
  }
}

/**
 * 失敗後に 1 回だけ再試行してよいか判定し、よければ待機する。
 * - 待機後も triggerAt + tolerance 内に収まること（遅れて送ると窓がずれる）
 * - 未ログインになっていないこと
 * - プロバイダが窓を報告できる場合、既に窓が始まっていないこと（タイムアウトでも実は届いていた等）
 */
async function shouldRetry(deps: EngineDeps, config: AiwsConfig, provider: AIProvider, triggerAt: Date): Promise<boolean> {
  const deadline = triggerAt.getTime() + config.timingToleranceMinutes * 60000;
  if (deps.now().getTime() + RETRY_DELAY_MS > deadline) {
    await deps.logger.info('trigger.no-retry', 'Not retrying: a retry would fall outside the timing tolerance.', { provider: provider.id });
    return false;
  }
  await (deps.sleep ?? defaultSleep)(RETRY_DELAY_MS);
  if ((await provider.checkAuthentication()).state === 'unauthenticated') {
    await deps.logger.info('trigger.no-retry', 'Not retrying: the provider CLI is not logged in.', { provider: provider.id });
    return false;
  }
  if (provider.capabilities.usageWindow === 'provider-reported') {
    const window = await provider.getUsageWindow();
    if (window.state === 'active') {
      await deps.logger.info('trigger.no-retry', 'Not retrying: the provider now reports an active window.', { provider: provider.id });
      return false;
    }
  }
  return true;
}

/** state に記録された、まだ終わっていない窓の終了時刻 */
function knownWindowEnd(state: AiwsState, id: ProviderId, now: Date): { knownWindowEndsAt?: Date } {
  const resetsAt = state.providers[id]?.lastWindow?.resetsAt;
  if (!resetsAt) return {};
  const end = new Date(resetsAt);
  return end.getTime() > now.getTime() ? { knownWindowEndsAt: end } : {};
}

export async function executeTrigger(deps: EngineDeps, config: AiwsConfig, provider: AIProvider): Promise<TriggerResult> {
  await mkdir(deps.paths.sandboxDir, { recursive: true, mode: 0o700 });
  return provider.triggerMinimalRequest({
    cwd: deps.paths.sandboxDir,
    timeoutMs: config.requestTimeoutSeconds * 1000,
    ...(config.providers[provider.id].model ? { model: config.providers[provider.id].model } : {}),
  });
}

/** トリガー結果を記録し、可能ならプロバイダ報告のリセット時刻で検証する */
export async function recordTriggerResult(
  deps: EngineDeps,
  config: AiwsConfig,
  state: AiwsState,
  provider: AIProvider,
  cycleKey: string,
  decision: Decision | null,
  result: TriggerResult,
  manual: boolean,
  /** 自動実行時の目標 ready 時刻。指定時は報告されたリセット時刻とのずれを検証する */
  expectedReadyAt?: Date,
): Promise<UsageWindowStatus | null> {
  const { logger } = deps;
  const id = provider.id;
  const now = deps.now();
  for (const w of result.safeguardWarnings) await logger.warn('trigger.safeguard', w, { provider: id });

  if (!result.ok) {
    addRecord(state, id, {
      cycleKey,
      at: now.toISOString(),
      outcome: 'failed',
      reason: result.error ?? 'unknown error',
      ...(manual ? { manual: true } : {}),
    });
    await logger.error('trigger.failed', `Minimal request failed: ${result.error}`, {
      provider: id,
      data: { exitCode: result.exitCode, timedOut: result.timedOut, durationMs: result.durationMs },
    });
    return null;
  }

  addRecord(state, id, {
    cycleKey,
    at: now.toISOString(),
    outcome: 'triggered',
    reason: decision ? `${decision.code}: ${decision.reason}` : 'manual trigger',
    ...(manual ? { manual: true } : {}),
  });
  await logger.info('trigger.ok', 'Minimal request completed.', {
    provider: id,
    data: { exitCode: result.exitCode, durationMs: result.durationMs, manual },
  });

  // 検証: プロバイダが窓情報を報告できる場合は読み直す
  if (provider.capabilities.usageWindow === 'provider-reported') {
    const after = await provider.getUsageWindow();
    if (after.confidence === 'confirmed' && after.resetsAt) {
      setObservedWindow(state, id, {
        resetsAt: after.resetsAt.toISOString(),
        confidence: 'confirmed',
        source: after.source,
        observedAt: deps.now().toISOString(),
      });
      const resetLabel = formatDateTimeInZone(after.resetsAt, config.timezone);
      const diffMin = expectedReadyAt ? Math.round((after.resetsAt.getTime() - expectedReadyAt.getTime()) / 60000) : 0;
      if (expectedReadyAt && Math.abs(diffMin) > config.timingToleranceMinutes) {
        // 例: 状態の読み取り後に別のリクエストで窓が始まっていた、窓の仕様が変わった等
        await logger.warn(
          'trigger.misaligned',
          `Provider reports the window resets at ${resetLabel}, ${Math.abs(diffMin)} min ${diffMin < 0 ? 'earlier' : 'later'} than the ready time ${formatInZone(expectedReadyAt, config.timezone)}. The window is not aligned.`,
          { provider: id, data: { diffMinutes: diffMin } },
        );
      } else {
        await logger.info('trigger.verified', `Provider reports the window resets at ${resetLabel}.`, { provider: id });
      }
      return after;
    }
    await logger.warn('trigger.unverified', `Could not verify the new reset time: ${after.detail ?? after.state}`, { provider: id });
    return after;
  }
  const estimate = new Date(now.getTime() + provider.capabilities.windowMinutes * 60000);
  setObservedWindow(state, id, {
    resetsAt: estimate.toISOString(),
    confidence: 'estimated',
    source: `local estimate (trigger time + ${provider.capabilities.windowMinutes} min)`,
    observedAt: now.toISOString(),
  });
  return null;
}
