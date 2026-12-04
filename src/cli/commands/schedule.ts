import { providerReadyAt, triggerModeSchema, type AiwsConfig, type ProviderId } from '../../config/schema.js';
import { formatDays } from '../../config/days.js';
import { requireConfig, saveConfig } from '../../config/store.js';
import { cycleParams } from '../../scheduler/engine.js';
import { applySchedule, enabledProviderIds } from '../../scheduler/install.js';
import { nextCycle } from '../../scheduler/window.js';
import { formatDateTimeInZone, formatHHmm, formatInZone, isValidHHmm } from '../../utils/time.js';
import type { CliContext } from '../context.js';
import { c, warn } from '../ui.js';
import { parseDaysOption } from './init.js';
import { parseProviderId, UserError } from './shared.js';

export interface ScheduleOptions {
  readyAt?: string;
  days?: string;
  notifications?: string;
  tolerance?: string;
  mode?: string;
}

export async function scheduleCommand(ctx: CliContext, providerArg: string | undefined, opts: ScheduleOptions): Promise<void> {
  const provider = parseProviderId(providerArg);
  const config = await requireConfig(ctx.paths.configFile);
  let changed = false;

  if (opts.readyAt !== undefined) {
    if (!isValidHHmm(opts.readyAt)) throw new UserError(`Invalid --ready-at "${opts.readyAt}". Use HH:mm, e.g. 08:00.`);
    if (provider) {
      config.providers[provider] = { ...config.providers[provider], enabled: true, readyAt: opts.readyAt };
    } else {
      config.readyAt = opts.readyAt;
      for (const id of Object.keys(config.providers) as ProviderId[]) {
        if (config.providers[id].readyAt) {
          ctx.out(c.dim(`Cleared ${id}-specific ready time (${config.providers[id].readyAt}).`));
          delete config.providers[id].readyAt;
        }
      }
    }
    changed = true;
  }
  if (opts.days !== undefined) {
    // 曜日は全プロバイダ共通の設定
    if (provider) throw new UserError('--days applies to all providers; run it without a provider argument.');
    config.days = parseDaysOption(opts.days);
    changed = true;
  }
  if (opts.notifications !== undefined) {
    const v = opts.notifications.trim().toLowerCase();
    if (v !== 'on' && v !== 'off') throw new UserError('--notifications must be "on" or "off".');
    config.notifications = v === 'on';
    changed = true;
  }
  if (opts.tolerance !== undefined) {
    const n = Number(opts.tolerance);
    if (!Number.isInteger(n) || n < 1 || n > 60) throw new UserError('--tolerance must be an integer between 1 and 60 minutes.');
    config.timingToleranceMinutes = n;
    changed = true;
  }
  if (opts.mode !== undefined) {
    const parsed = triggerModeSchema.safeParse(opts.mode);
    if (!parsed.success) throw new UserError('--mode must be "conservative" or "best-effort".');
    config.triggerMode = parsed.data;
    changed = true;
  }

  if (changed) {
    await saveConfig(ctx.paths.configFile, config);
    await ctx.logger.info('config.updated', 'Schedule configuration updated.', {
      data: {
        readyAt: config.readyAt,
        days: formatDays(config.days),
        provider: provider ?? 'all',
        notifications: config.notifications,
        tolerance: config.timingToleranceMinutes,
        mode: config.triggerMode,
      },
    });
  }

  printSchedule(ctx, config);

  if (changed && config.enabled) {
    if (!ctx.launchd.isSupported()) {
      ctx.out(warn('launchd is only available on macOS; the scheduler was not installed.'));
      return;
    }
    const result = await applySchedule(config, ctx);
    if (result.action === 'installed') {
      ctx.out(`\nLaunchAgent updated (${ctx.launchd.label}); wakes at ${result.times.map(formatHHmm).join(', ')} (${ctx.systemTimeZone}).`);
    }
  } else if (!config.enabled) {
    ctx.out(c.dim('\nAutomatic scheduling is disabled. Run `aiws enable` to activate it.'));
  }
}

export function printSchedule(ctx: CliContext, config: AiwsConfig): void {
  const ids = enabledProviderIds(config);
  ctx.out(`Timezone: ${config.timezone}`);
  ctx.out(`Days: ${formatDays(config.days)}   Notifications: ${config.notifications ? 'on' : 'off'}`);
  ctx.out(`Mode: ${config.triggerMode}   Tolerance: ±${config.timingToleranceMinutes} min`);
  if (ids.length === 0) {
    ctx.out(warn('No providers are enabled. Run `aiws init` or `aiws schedule <provider> --ready-at HH:mm`.'));
    return;
  }
  for (const id of ids) {
    const provider = ctx.providers[id];
    const cycle = nextCycle(ctx.now(), cycleParams(config, provider));
    ctx.out('');
    ctx.out(c.bold(provider.displayName));
    ctx.out(`  Target ready time: ${providerReadyAt(config, id)}`);
    ctx.out(`  Window length: ${provider.capabilities.windowMinutes} min (${provider.capabilities.windowSource})`);
    ctx.out(
      `  Candidate trigger time: ${formatInZone(cycle.triggerAt, config.timezone)}  (next: ${formatDateTimeInZone(cycle.triggerAt, config.timezone)})`,
    );
  }
}
