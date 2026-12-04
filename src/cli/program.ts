import { Command } from 'commander';
import { ConfigError } from '../config/store.js';
import { VERSION } from '../version.js';
import { createContext, type CliContext } from './context.js';
import { doctorCommand } from './commands/doctor.js';
import { initCommand } from './commands/init.js';
import { logsCommand } from './commands/logs.js';
import { runCommand } from './commands/run.js';
import { scheduleCommand } from './commands/schedule.js';
import { UserError } from './commands/shared.js';
import { statusCommand } from './commands/status.js';
import { disableCommand, enableCommand, uninstallSchedulerCommand } from './commands/toggle.js';
import { triggerCommand } from './commands/trigger.js';

export function buildProgram(getContext: () => CliContext = () => createContext()): Command {
  const program = new Command();
  program
    .name('aiws')
    .description('AI Window Scheduler — align AI coding assistant usage windows with your working hours.')
    .version(VERSION, '-v, --version');

  program
    .command('init')
    .description('Interactive setup wizard')
    .option('--ready-at <HH:mm>', 'time the usage window should be ready')
    .option('--days <days>', 'days to trigger, by ready date: daily, weekdays, weekends, mon-fri, mon,wed,fri')
    .option('--timezone <tz>', 'IANA time zone (default: system time zone)')
    .option('--providers <list>', 'comma-separated providers (claude,codex)')
    .option('--mode <mode>', 'conservative | best-effort')
    .option('--enable', 'enable automatic scheduling')
    .option('--no-enable', 'do not enable automatic scheduling')
    .option('-y, --yes', 'non-interactive: accept defaults for unspecified options')
    .action((opts) => initCommand(getContext(), opts));

  program
    .command('schedule')
    .description('Configure or update the schedule')
    .argument('[provider]', 'claude | codex (default: all providers)')
    .option('--ready-at <HH:mm>', 'time the usage window should be ready')
    .option('--days <days>', 'days to trigger (all providers): daily, weekdays, weekends, mon-fri, mon,wed,fri')
    .option('--notifications <on|off>', 'macOS notifications for failed or missed triggers')
    .option('--tolerance <minutes>', 'timing tolerance in minutes (1-60)')
    .option('--mode <mode>', 'conservative | best-effort')
    .action((provider, opts) => scheduleCommand(getContext(), provider, opts));

  program
    .command('status')
    .description('Show provider and scheduler status')
    .option('--offline', 'do not query provider authentication or usage')
    .option('--json', 'output machine-readable JSON')
    .action((opts) => statusCommand(getContext(), opts));

  program
    .command('doctor')
    .description('Diagnose the local environment')
    .action(() => doctorCommand(getContext()));

  program
    .command('logs')
    .description('Show recent scheduler activity')
    .option('--tail <n>', 'number of entries to show', '20')
    .option('--provider <id>', 'filter by provider (claude | codex)')
    .option('--debug', 'include debug entries')
    .option('--json', 'output raw JSON lines')
    .action((opts) => logsCommand(getContext(), opts));

  program
    .command('trigger')
    .description('Manually send a minimal request to start a usage window')
    .option('--provider <id>', 'claude | codex (default: all enabled providers)')
    .option('--dry-run', 'show the planned action without contacting the provider')
    .option('-y, --yes', 'skip the confirmation prompt')
    .action((opts) => triggerCommand(getContext(), opts));

  program
    .command('enable')
    .description('Enable scheduled execution (installs the LaunchAgent)')
    .action(() => enableCommand(getContext()));
  program
    .command('disable')
    .description('Disable scheduled execution')
    .action(() => disableCommand(getContext()));
  program
    .command('uninstall-scheduler')
    .description('Remove the LaunchAgent (keeps configuration and logs)')
    .action(() => uninstallSchedulerCommand(getContext()));

  program
    .command('run', { hidden: true })
    .description('Internal: scheduled run invoked by launchd')
    .option('--dry-run', 'evaluate without sending requests')
    .action((opts) => runCommand(getContext(), opts));

  return program;
}

export async function main(argv: string[] = process.argv): Promise<void> {
  try {
    await buildProgram().parseAsync(argv);
  } catch (err) {
    const e = err as Error;
    if (e instanceof UserError || e instanceof ConfigError) {
      process.stderr.write(`Error: ${e.message}\n`);
    } else if (e.name === 'ExitPromptError') {
      process.stderr.write('Cancelled.\n');
    } else {
      process.stderr.write(`Unexpected error: ${e.message}\n`);
      if (process.env.AIWS_DEBUG) process.stderr.write(`${e.stack}\n`);
    }
    process.exitCode = 1;
  }
}
