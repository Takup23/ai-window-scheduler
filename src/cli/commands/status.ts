import { PROVIDER_IDS, providerReadyAt, type AiwsConfig, type ProviderId } from '../../config/schema.js';
import { formatDays } from '../../config/days.js';
import { loadConfig } from '../../config/store.js';
import type { UsageWindowStatus } from '../../providers/types.js';
import { cycleParams } from '../../scheduler/engine.js';
import { loadState, type AiwsState } from '../../scheduler/state.js';
import { nextCycle, previousCycle } from '../../scheduler/window.js';
import { formatDateTimeInZone, formatInZone } from '../../utils/time.js';
import { VERSION } from '../../version.js';
import type { CliContext } from '../context.js';
import { c, yesNo } from '../ui.js';

export const CONFIDENCE_LABEL = {
  confirmed: 'Provider-confirmed',
  estimated: 'Estimated (local calculation)',
  unknown: 'Unknown',
} as const;

export async function statusCommand(ctx: CliContext, opts: { offline?: boolean; json?: boolean }): Promise<void> {
  if (opts.json) {
    ctx.out(JSON.stringify(await collectStatus(ctx, Boolean(opts.offline)), null, 2));
    return;
  }
  ctx.out(c.bold(`AI Window Scheduler v${VERSION}`));
  ctx.out('');
  const loaded = await loadConfig(ctx.paths.configFile);
  if (loaded.status !== 'ok') {
    ctx.out(loaded.status === 'missing' ? 'Not configured. Run `aiws init` to get started.' : c.red(loaded.error));
    return;
  }
  const config = loaded.config;
  const state = await loadState(ctx.paths.stateFile);
  const loadedJob = ctx.launchd.isSupported() ? await ctx.launchd.isLoaded() : false;

  ctx.out(`Target ready time: ${config.readyAt}`);
  ctx.out(`Days: ${formatDays(config.days)}`);
  ctx.out(`Timezone: ${config.timezone}`);
  ctx.out(`Trigger mode: ${config.triggerMode}   Tolerance: ±${config.timingToleranceMinutes} min`);
  ctx.out(`Notifications: ${config.notifications ? 'on (failures and missed triggers)' : 'off'}`);

  for (const id of PROVIDER_IDS) {
    await printProvider(ctx, config, state, id, Boolean(opts.offline), loadedJob);
  }

  ctx.out('');
  const schedulerLabel = !ctx.launchd.isSupported()
    ? c.yellow('Unavailable (launchd requires macOS)')
    : config.enabled && loadedJob
      ? c.green('Active')
      : config.enabled
        ? c.red('Enabled in config but LaunchAgent is not loaded — run `aiws enable`')
        : 'Disabled';
  ctx.out(`Scheduler: ${schedulerLabel}`);
  if (state.lastRun)
    ctx.out(
      c.dim(`Last scheduled activity: ${formatDateTimeInZone(new Date(state.lastRun.at), config.timezone)} (${state.lastRun.summary})`),
    );
  if (opts.offline) ctx.out(c.dim('Offline mode: provider authentication and usage were not queried.'));
}

async function printProvider(
  ctx: CliContext,
  config: AiwsConfig,
  state: AiwsState,
  id: ProviderId,
  offline: boolean,
  jobLoaded: boolean,
): Promise<void> {
  const provider = ctx.providers[id];
  const pc = config.providers[id];
  ctx.out('');
  ctx.out(c.bold(provider.displayName));
  const install = await provider.getInstallInfo();
  ctx.out(`  Installed: ${yesNo(install.installed)}${install.version ? c.dim(` (v${install.version})`) : ''}`);
  if (!install.installed) {
    ctx.out(`  Scheduler: ${pc.enabled ? c.yellow('Enabled, but CLI not found') : 'Not enabled'}`);
    return;
  }
  if (!offline) {
    const auth = await provider.checkAuthentication();
    const authLabel = auth.state === 'authenticated' ? 'Yes' : auth.state === 'unauthenticated' ? c.red('No') : c.yellow('Unknown');
    ctx.out(
      `  Authenticated: ${authLabel}${auth.method ? c.dim(` (${auth.method})`) : ''}${auth.state !== 'authenticated' && auth.detail ? c.dim(` — ${auth.detail}`) : ''}`,
    );
  }
  ctx.out(`  Scheduler: ${pc.enabled ? (config.enabled ? 'Enabled' : 'Configured (scheduler disabled)') : 'Not enabled'}`);

  // 現在の使用量窓
  let window: UsageWindowStatus | undefined;
  if (!offline) {
    window = await provider.getUsageWindow();
    ctx.out(`  Current window: ${describeWindow(window, config.timezone)}`);
  }

  if (!pc.enabled) return;
  const params = cycleParams(config, provider);
  const now = ctx.now();
  const next = nextCycle(now, params);
  ctx.out(`  Ready at: ${providerReadyAt(config, id)}`);
  ctx.out(
    `  Next trigger: ${formatInZone(next.triggerAt, config.timezone)} ${c.dim(`(${formatDateTimeInZone(next.triggerAt, config.timezone)})`)}`,
  );
  const neverAutoTriggers = provider.capabilities.usageWindow === 'none' && config.triggerMode === 'conservative';
  if (neverAutoTriggers) {
    // conservative モードでは自動トリガーしないので、リセット時刻の見込みは示せない
    ctx.out(`  Reset estimate: ${c.yellow('Unknown')} ${c.dim('(no automatic trigger in conservative mode)')}`);
    ctx.out('  Confidence: Unknown');
  } else {
    ctx.out(`  Reset estimate: ${formatInZone(next.readyAt, config.timezone)}`);
    ctx.out(
      `  Confidence: ${provider.capabilities.usageWindow === 'provider-reported' ? 'Estimated (will be checked against the provider at trigger time)' : 'Estimated (provider exposes no usage-window data)'}`,
    );
  }

  // 自動トリガーの見込み
  if (provider.capabilities.usageWindow === 'none') {
    ctx.out(
      `  Auto-trigger: ${config.triggerMode === 'best-effort' ? c.yellow('best-effort (state cannot be verified)') : c.yellow('skipped in conservative mode (state unknown)')}`,
    );
  } else {
    ctx.out('  Auto-trigger: only when the provider confirms no active window');
  }

  // 直近の記録・取りこぼし検出
  const records = state.providers[id]?.records ?? [];
  const last = records[records.length - 1];
  if (last) {
    ctx.out(`  Last result: ${last.outcome} at ${formatDateTimeInZone(new Date(last.at), config.timezone)} ${c.dim(`— ${last.reason}`)}`);
  }
  const prev = previousCycle(now, params);
  if (
    prev &&
    config.enabled &&
    jobLoaded &&
    now.getTime() > prev.triggerAt.getTime() + config.timingToleranceMinutes * 60000 &&
    !records.some((r) => r.cycleKey === prev.key) &&
    // 設定更新直後の誤検知を避けるため、記録が一つもない場合は表示しない
    records.length > 0
  ) {
    ctx.out(
      c.yellow(
        `  Missed: no run was recorded for the ${formatDateTimeInZone(prev.triggerAt, config.timezone)} trigger (Mac asleep or off?).`,
      ),
    );
  }
  const lastWindow = state.providers[id]?.lastWindow;
  if (lastWindow && new Date(lastWindow.resetsAt).getTime() > now.getTime()) {
    ctx.out(
      `  Last known reset: ${formatDateTimeInZone(new Date(lastWindow.resetsAt), config.timezone)} ${c.dim(`(${CONFIDENCE_LABEL[lastWindow.confidence]}, ${lastWindow.source})`)}`,
    );
  }
}

export function describeWindow(window: UsageWindowStatus, tz: string): string {
  const label = CONFIDENCE_LABEL[window.confidence];
  if (window.state === 'active' && window.resetsAt) {
    const used = window.usedPercent !== undefined ? `, ${window.usedPercent}% used` : '';
    return `active, resets at ${formatDateTimeInZone(window.resetsAt, tz)}${used} (${label})`;
  }
  if (window.state === 'inactive') return `no active window (${label})`;
  return `${c.yellow('Unknown')}${window.detail ? c.dim(` — ${window.detail}`) : ''}`;
}

/**
 * `aiws status --json` 用の機械可読な状態。
 * 時刻はすべて ISO 8601（UTC）。トークンやメールアドレス等は含まない。
 */
export async function collectStatus(ctx: CliContext, offline: boolean): Promise<Record<string, unknown>> {
  const loaded = await loadConfig(ctx.paths.configFile);
  if (loaded.status !== 'ok') {
    return { version: VERSION, configured: false, ...(loaded.status === 'invalid' ? { error: loaded.error } : {}) };
  }
  const config = loaded.config;
  const state = await loadState(ctx.paths.stateFile);
  const supported = ctx.launchd.isSupported();
  const jobLoaded = supported ? await ctx.launchd.isLoaded() : false;
  const now = ctx.now();
  const providers: Record<string, unknown>[] = [];
  for (const id of PROVIDER_IDS) {
    const provider = ctx.providers[id];
    const pc = config.providers[id];
    const install = await provider.getInstallInfo();
    const entry: Record<string, unknown> = {
      id,
      name: provider.displayName,
      enabled: pc.enabled,
      installed: install.installed,
      ...(install.version ? { cliVersion: install.version } : {}),
    };
    if (install.installed && !offline) {
      const auth = await provider.checkAuthentication();
      entry.auth = { state: auth.state, ...(auth.method ? { method: auth.method } : {}) };
      const w = await provider.getUsageWindow();
      entry.window = {
        state: w.state,
        confidence: w.confidence,
        source: w.source,
        ...(w.resetsAt ? { resetsAt: w.resetsAt.toISOString() } : {}),
        ...(w.usedPercent !== undefined ? { usedPercent: w.usedPercent } : {}),
      };
    }
    if (pc.enabled) {
      const next = nextCycle(now, cycleParams(config, provider));
      entry.readyAt = providerReadyAt(config, id);
      entry.nextTrigger = { triggerAt: next.triggerAt.toISOString(), readyAt: next.readyAt.toISOString() };
    }
    const records = state.providers[id]?.records ?? [];
    const last = records[records.length - 1];
    if (last) entry.lastResult = last;
    const lastWindow = state.providers[id]?.lastWindow;
    if (lastWindow) entry.lastKnownWindow = lastWindow;
    providers.push(entry);
  }
  return {
    version: VERSION,
    configured: true,
    config: {
      readyAt: config.readyAt,
      days: config.days,
      timezone: config.timezone,
      triggerMode: config.triggerMode,
      toleranceMinutes: config.timingToleranceMinutes,
      notifications: config.notifications,
      enabled: config.enabled,
    },
    scheduler: { supported, loaded: jobLoaded, active: supported && config.enabled && jobLoaded },
    providers,
    ...(state.lastRun ? { lastRun: state.lastRun } : {}),
    offline,
  };
}
