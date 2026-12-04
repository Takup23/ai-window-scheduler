import { constants } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import os from 'node:os';
import { PROVIDER_IDS } from '../../config/schema.js';
import { loadConfig } from '../../config/store.js';
import { buildPlist, scheduleTimes } from '../../scheduler/install.js';
import {
  isSystemSleepDisabled,
  parseRepeatingWakeTimes,
  suggestedWakeCommand,
  uncoveredTriggerTimes,
  WAKE_LEAD_MINUTES,
} from '../../scheduler/wake.js';
import { formatHHmm } from '../../utils/time.js';
import type { CliContext } from '../context.js';
import { c, fail, ok, warn } from '../ui.js';

interface Check {
  status: 'pass' | 'warn' | 'fail';
  label: string;
  hint?: string;
}

export async function runDoctorChecks(ctx: CliContext): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (status: Check['status'], label: string, hint?: string) => checks.push({ status, label, ...(hint ? { hint } : {}) });

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 22) add('pass', `Node.js ${process.versions.node} (22+ required)`);
  else
    add(
      'fail',
      `Node.js ${process.versions.node} is too old`,
      'Install Node.js 22 or newer (https://nodejs.org, or a version manager such as nvm, fnm or mise).',
    );

  if (process.platform === 'darwin') add('pass', `macOS detected (${os.release()})`);
  else
    add(
      'warn',
      `Operating system: ${process.platform}`,
      'Automatic scheduling uses launchd and requires macOS. Other commands still work.',
    );

  const loaded = await loadConfig(ctx.paths.configFile);
  const config = loaded.status === 'ok' ? loaded.config : undefined;

  for (const id of PROVIDER_IDS) {
    const provider = ctx.providers[id];
    const wanted = config?.providers[id].enabled ?? false;
    const info = await provider.getInstallInfo();
    if (!info.installed) {
      add(
        wanted ? 'fail' : 'warn',
        `${provider.displayName} not found in PATH`,
        id === 'claude'
          ? 'Install: https://code.claude.com/docs (npm install -g @anthropic-ai/claude-code)'
          : 'Install: npm install -g @openai/codex',
      );
      continue;
    }
    add('pass', `${provider.displayName} installed${info.version ? ` (v${info.version})` : ''} at ${info.path}`);
    const auth = await provider.checkAuthentication();
    if (auth.state === 'authenticated') add('pass', `${provider.displayName} authenticated${auth.method ? ` (${auth.method})` : ''}`);
    else if (auth.state === 'unauthenticated')
      add(
        wanted ? 'fail' : 'warn',
        `${provider.displayName} is not logged in`,
        id === 'claude' ? 'Run `claude auth login`.' : 'Run `codex login`.',
      );
    else add('warn', `${provider.displayName} authentication could not be determined`, auth.detail);
    if (provider.capabilities.usageWindow === 'none') {
      add(
        'warn',
        `${provider.displayName}: usage-window state is not readable`,
        'Automatic triggers for this provider are skipped in conservative mode.',
      );
    }
  }

  if (loaded.status === 'ok') add('pass', `Configuration valid (${ctx.paths.configFile})`);
  else if (loaded.status === 'missing') add('fail', 'Configuration not found', 'Run `aiws init`.');
  else add('fail', 'Configuration invalid', loaded.error);

  if (ctx.launchd.isSupported()) {
    if (await ctx.launchd.launchctlAvailable()) add('pass', 'launchd available');
    else add('fail', 'launchctl could not be executed', 'Check that /bin/launchctl exists.');

    const installed = await ctx.launchd.readInstalledPlist();
    const loadedJob = await ctx.launchd.isLoaded();
    if (config?.enabled) {
      if (!installed) add('fail', 'Scheduler enabled but LaunchAgent is missing', 'Run `aiws enable`.');
      else if (!loadedJob) add('fail', 'LaunchAgent exists but is not loaded', 'Run `aiws enable` to reload it.');
      else {
        const expected = buildPlist(config, ctx);
        if (expected !== installed)
          add('warn', 'LaunchAgent is out of date', 'Run `aiws enable` to regenerate it (e.g. after upgrading aiws or Node).');
        else add('pass', `Scheduler configured (${ctx.launchd.plistPath})`);
      }
      await checkWakeSchedule(ctx, scheduleTimes(config, ctx), add);
      if (/[\\/]_npx[\\/]/.test(ctx.cliEntry))
        add(
          'warn',
          'aiws is running from a temporary npx cache',
          'Install globally (`npm install -g ai-window-scheduler`) so the LaunchAgent path stays valid.',
        );
    } else {
      add(
        installed && loadedJob ? 'warn' : 'pass',
        installed && loadedJob ? 'LaunchAgent loaded while scheduling is disabled' : 'Scheduler not enabled',
        installed && loadedJob ? 'Run `aiws disable`.' : 'Run `aiws enable` to activate automatic scheduling.',
      );
    }
  }

  try {
    await mkdir(ctx.paths.logsDir, { recursive: true, mode: 0o700 });
    await access(ctx.paths.logsDir, constants.W_OK);
    add('pass', `Log directory writable (${ctx.paths.logsDir})`);
  } catch (err) {
    add('fail', `Log directory not writable (${ctx.paths.logsDir})`, `Check permissions: ${(err as Error).message}`);
  }
  return checks;
}

/**
 * launchd はスリープ中の Mac を起こさないため、トリガー時刻の直前に起床予定があるか確認する。
 * システムスリープが無効（sleep 0）なら起床は不要。
 */
async function checkWakeSchedule(
  ctx: CliContext,
  triggers: ReturnType<typeof scheduleTimes>,
  add: (status: Check['status'], label: string, hint?: string) => void,
): Promise<void> {
  if (triggers.length === 0) return;
  const settings = await ctx.exec('/usr/bin/pmset', ['-g'], { timeoutMs: 10000 });
  if (settings.code === 0 && isSystemSleepDisabled(settings.stdout)) {
    add('pass', 'System sleep is disabled; no wake schedule needed');
    return;
  }
  const sched = await ctx.exec('/usr/bin/pmset', ['-g', 'sched'], { timeoutMs: 10000 });
  if (sched.code !== 0) {
    add(
      'warn',
      'Could not read the power schedule (pmset -g sched)',
      'If the Mac sleeps at trigger time, the run is missed. See README "macOS sleep behavior".',
    );
    return;
  }
  const missing = uncoveredTriggerTimes(triggers, parseRepeatingWakeTimes(sched.stdout));
  if (missing.length === 0) {
    add('pass', `A scheduled wake precedes every trigger time (${triggers.map(formatHHmm).join(', ')})`);
    return;
  }
  add(
    'warn',
    `No scheduled wake within ${WAKE_LEAD_MINUTES} min before trigger ${missing.map(formatHHmm).join(', ')} — runs are missed if the Mac is asleep`,
    `Keep the Mac awake, or schedule a wake (system-wide, needs admin): \`${suggestedWakeCommand(missing[0]!)}\``,
  );
}

export async function doctorCommand(ctx: CliContext): Promise<void> {
  ctx.out(c.bold('AIWS Doctor'));
  ctx.out('');
  const checks = await runDoctorChecks(ctx);
  for (const ch of checks) {
    ctx.out(ch.status === 'pass' ? ok(ch.label) : ch.status === 'warn' ? warn(ch.label) : fail(ch.label));
    if (ch.hint && ch.status !== 'pass') ctx.out(c.dim(`    → ${ch.hint}`));
  }
  ctx.out('');
  const failed = checks.filter((x) => x.status === 'fail').length;
  const warned = checks.filter((x) => x.status === 'warn').length;
  if (failed === 0 && warned === 0) ctx.out(c.green('All checks passed.'));
  else if (failed === 0) ctx.out(c.yellow(`All required checks passed (${warned} warning${warned === 1 ? '' : 's'}).`));
  else {
    ctx.out(c.red(`${failed} check${failed === 1 ? '' : 's'} failed.`));
    process.exitCode = 1;
  }
}
