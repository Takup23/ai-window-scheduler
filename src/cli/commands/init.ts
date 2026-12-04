import { checkbox, confirm, input, select } from '@inquirer/prompts';
import { CONFIG_VERSION, PROVIDER_IDS, type AiwsConfig, type ProviderId, type TriggerMode } from '../../config/schema.js';
import { DaysParseError, formatDays, parseDays, WEEKDAYS, type Weekday } from '../../config/days.js';
import { loadConfig, saveConfig } from '../../config/store.js';
import { applySchedule } from '../../scheduler/install.js';
import { detectSystemTimeZone, formatHHmm, isValidHHmm, isValidTimeZone } from '../../utils/time.js';
import type { CliContext } from '../context.js';
import { c, ok, warn } from '../ui.js';
import { printSchedule } from './schedule.js';
import { UserError } from './shared.js';

export interface InitOptions {
  readyAt?: string;
  days?: string;
  timezone?: string;
  providers?: string;
  mode?: string;
  enable?: boolean;
  yes?: boolean;
}

export interface InitPrompts {
  checkbox: typeof checkbox;
  input: typeof input;
  confirm: typeof confirm;
  select: typeof select;
}

const defaultPrompts: InitPrompts = { checkbox, input, confirm, select };

export async function initCommand(ctx: CliContext, opts: InitOptions, prompts: InitPrompts = defaultPrompts): Promise<void> {
  const nonInteractive = Boolean(opts.yes) || !ctx.isInteractive;
  ctx.out(c.bold('AI Window Scheduler'));
  ctx.out('');

  const existing = await loadConfig(ctx.paths.configFile);
  const previous = existing.status === 'ok' ? existing.config : undefined;

  // プロバイダ検出
  const detected: Record<ProviderId, boolean> = { claude: false, codex: false };
  for (const id of PROVIDER_IDS) detected[id] = await ctx.providers[id].detectInstallation();

  let providers: ProviderId[];
  if (opts.providers !== undefined) {
    providers = opts.providers
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean) as ProviderId[];
    const bad = providers.filter((p) => !(PROVIDER_IDS as readonly string[]).includes(p));
    if (bad.length) throw new UserError(`Unknown provider(s): ${bad.join(', ')}. Supported: ${PROVIDER_IDS.join(', ')}.`);
  } else if (nonInteractive) {
    providers = PROVIDER_IDS.filter((id) => detected[id]);
  } else {
    providers = await prompts.checkbox<ProviderId>({
      message: 'Select providers:',
      choices: PROVIDER_IDS.map((id) => ({
        name: `${ctx.providers[id].displayName}${detected[id] ? '' : ' (not installed)'}`,
        value: id,
        checked: previous ? previous.providers[id].enabled : detected[id],
      })),
    });
  }
  if (providers.length === 0) throw new UserError('Select at least one provider. Install Claude Code or Codex CLI first.');
  for (const id of providers) {
    if (!detected[id]) ctx.out(warn(`${ctx.providers[id].displayName} was not found in PATH. Install it before the first trigger.`));
  }

  // ready 時刻
  let readyAt = opts.readyAt ?? previous?.readyAt ?? '08:00';
  if (opts.readyAt === undefined && !nonInteractive) {
    readyAt = await prompts.input({
      message: 'What time should your usage window be ready? (HH:mm)',
      default: readyAt,
      validate: (v) => (isValidHHmm(v.trim()) ? true : 'Enter a 24-hour time such as 08:00'),
    });
    readyAt = readyAt.trim();
  }
  if (!isValidHHmm(readyAt)) throw new UserError(`Invalid ready time "${readyAt}". Use HH:mm, e.g. 08:00.`);

  // 曜日
  let days: Weekday[] = previous?.days ?? [...WEEKDAYS];
  if (opts.days !== undefined) {
    days = parseDaysOption(opts.days);
  } else if (!nonInteractive) {
    const answer = await prompts.input({
      message: 'Which days? (e.g. daily, weekdays, mon-fri, mon,wed,fri)',
      default: days.length === WEEKDAYS.length ? 'daily' : days.join(','),
      validate: (v) => {
        try {
          parseDays(v);
          return true;
        } catch (err) {
          return (err as Error).message;
        }
      },
    });
    days = parseDaysOption(answer);
  }

  // タイムゾーン（システムから自動検出、上書き可）
  let timezone = opts.timezone ?? previous?.timezone ?? detectSystemTimeZone();
  if (opts.timezone === undefined && !nonInteractive) {
    timezone = (
      await prompts.input({
        message: 'Timezone:',
        default: timezone,
        validate: (v) => (isValidTimeZone(v.trim()) ? true : 'Enter an IANA time zone such as Asia/Tokyo'),
      })
    ).trim();
  }
  if (!isValidTimeZone(timezone)) throw new UserError(`Unknown time zone "${timezone}". Use an IANA name such as Asia/Tokyo.`);

  // トリガーモード（Claude は状態を読めないため、best-effort は明示的オプトイン）
  let mode: TriggerMode = previous?.triggerMode ?? 'conservative';
  if (opts.mode !== undefined) {
    if (opts.mode !== 'conservative' && opts.mode !== 'best-effort') throw new UserError('--mode must be "conservative" or "best-effort".');
    mode = opts.mode;
  } else if (!nonInteractive && providers.includes('claude')) {
    ctx.out(c.dim('Claude Code does not expose its usage-window state, so aiws cannot tell whether a request will start a new window.'));
    mode = await prompts.select<TriggerMode>({
      message: "When a provider's usage-window state is unknown:",
      default: mode,
      choices: [
        { name: 'Skip the automatic trigger (conservative, recommended)', value: 'conservative' },
        { name: 'Send the minimal request anyway (best-effort)', value: 'best-effort' },
      ],
    });
  }

  // 自動スケジュール
  // LaunchAgent のインストールには明示的な同意が必要:
  // 対話時は確認プロンプト、非対話時は --enable または --yes が指定された場合のみ。
  let enable: boolean;
  if (opts.enable !== undefined) {
    enable = opts.enable;
  } else if (!nonInteractive) {
    enable = await prompts.confirm({ message: 'Enable automatic scheduling?', default: previous?.enabled ?? true });
  } else if (opts.yes) {
    enable = previous?.enabled ?? true;
  } else {
    enable = false;
    ctx.out(warn('Non-interactive session without --yes or --enable: automatic scheduling was not enabled.'));
  }
  if (enable && !ctx.launchd.isSupported()) {
    ctx.out(warn('Automatic scheduling requires macOS (launchd). Saving configuration with scheduling disabled.'));
    enable = false;
  }

  const config: AiwsConfig = {
    version: CONFIG_VERSION,
    timezone,
    readyAt,
    days,
    enabled: enable,
    triggerMode: mode,
    providers: {
      claude: { ...(previous?.providers.claude ?? {}), enabled: providers.includes('claude') },
      codex: { ...(previous?.providers.codex ?? {}), enabled: providers.includes('codex') },
    },
    notifications: previous?.notifications ?? true,
    timingToleranceMinutes: previous?.timingToleranceMinutes ?? 10,
    requestTimeoutSeconds: previous?.requestTimeoutSeconds ?? 120,
  };
  await saveConfig(ctx.paths.configFile, config);
  await ctx.logger.info('config.saved', 'Configuration saved by aiws init.', {
    data: { readyAt, days: formatDays(days), timezone, mode, enabled: enable, providers },
  });

  ctx.out('');
  ctx.out(ok(`Configuration saved successfully (${ctx.paths.configFile}).`));
  ctx.out('');
  printSchedule(ctx, config);

  const result = await applySchedule(config, ctx);
  ctx.out('');
  if (result.action === 'installed') {
    ctx.out(ok(`Scheduler installed (${ctx.launchd.label}); wakes at ${result.times.map(formatHHmm).join(', ')} (${ctx.systemTimeZone}).`));
    ctx.out(c.dim('  Note: launchd does not wake a sleeping Mac. Missed triggers are skipped, never sent late.'));
  } else {
    ctx.out('Automatic scheduling is disabled. Run `aiws enable` when you are ready.');
  }
  if (mode === 'conservative' && providers.includes('claude')) {
    ctx.out(warn('Claude Code automatic triggers will be skipped in conservative mode (usage state unknown).'));
  }
  ctx.out(c.dim('Run `aiws status` or `aiws doctor` to check your setup.'));
}

/** --days の値を解釈する（不正なら UserError） */
export function parseDaysOption(value: string): Weekday[] {
  try {
    return parseDays(value);
  } catch (err) {
    if (err instanceof DaysParseError) throw new UserError(`Invalid --days "${value}": ${err.message}`);
    throw err;
  }
}
