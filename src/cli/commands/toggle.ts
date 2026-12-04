import { requireConfig, saveConfig } from '../../config/store.js';
import { applySchedule, enabledProviderIds } from '../../scheduler/install.js';
import { formatHHmm } from '../../utils/time.js';
import type { CliContext } from '../context.js';
import { ok, warn } from '../ui.js';
import { UserError } from './shared.js';

export async function enableCommand(ctx: CliContext): Promise<void> {
  const config = await requireConfig(ctx.paths.configFile);
  if (enabledProviderIds(config).length === 0) {
    throw new UserError('No providers are enabled. Run `aiws init` or `aiws schedule <provider> --ready-at HH:mm` first.');
  }
  if (!ctx.launchd.isSupported()) throw new UserError('Automatic scheduling requires macOS (launchd).');
  config.enabled = true;
  await saveConfig(ctx.paths.configFile, config);
  const result = await applySchedule(config, ctx);
  await ctx.logger.info('scheduler.enabled', 'Automatic scheduling enabled.');
  ctx.out(ok(`Scheduler enabled (${ctx.launchd.label}). Wakes at ${result.times.map(formatHHmm).join(', ')} (${ctx.systemTimeZone}).`));
  if (config.triggerMode === 'conservative' && config.providers.claude.enabled) {
    ctx.out(warn('Claude Code usage-window state cannot be read; in conservative mode its automatic triggers are skipped.'));
    ctx.out('  Use `aiws schedule --mode best-effort` to opt in to best-effort triggering.');
  }
}

export async function disableCommand(ctx: CliContext): Promise<void> {
  const config = await requireConfig(ctx.paths.configFile);
  config.enabled = false;
  await saveConfig(ctx.paths.configFile, config);
  if (ctx.launchd.isSupported() && (await ctx.launchd.readInstalledPlist())) await ctx.launchd.disable();
  await ctx.logger.info('scheduler.disabled', 'Automatic scheduling disabled.');
  ctx.out(ok('Scheduler disabled. No automatic requests will be sent.'));
  ctx.out('  Provider CLIs and their logins were not touched. Run `aiws enable` to resume.');
}

export async function uninstallSchedulerCommand(ctx: CliContext): Promise<void> {
  if (!ctx.launchd.isSupported()) throw new UserError('launchd is only available on macOS.');
  await ctx.launchd.uninstall();
  try {
    const config = await requireConfig(ctx.paths.configFile);
    config.enabled = false;
    await saveConfig(ctx.paths.configFile, config);
  } catch {
    // 設定が無くても LaunchAgent の削除は成功扱い
  }
  await ctx.logger.info('scheduler.uninstalled', 'LaunchAgent removed.');
  ctx.out(ok(`LaunchAgent removed (${ctx.launchd.plistPath}).`));
  ctx.out('  Configuration and logs were kept. Provider CLIs and their logins were not touched.');
}
