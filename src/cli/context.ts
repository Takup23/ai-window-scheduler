import { realpathSync } from 'node:fs';
import { resolvePaths, type AiwsPaths } from '../config/paths.js';
import type { ProviderId } from '../config/schema.js';
import { createProviders, defaultProviderDeps } from '../providers/registry.js';
import type { AIProvider } from '../providers/types.js';
import { LaunchdManager } from '../scheduler/launchd.js';
import type { ScheduleEnv } from '../scheduler/install.js';
import { execFile, type ExecFn } from '../utils/exec.js';
import { Logger } from '../utils/logger.js';
import { detectSystemTimeZone } from '../utils/time.js';

export interface CliContext extends ScheduleEnv {
  paths: AiwsPaths;
  providers: Record<ProviderId, AIProvider>;
  logger: Logger;
  exec: ExecFn;
  out: (line?: string) => void;
  err: (line?: string) => void;
  isInteractive: boolean;
}

function resolveCliEntry(): string {
  const entry = process.argv[1] ?? '';
  try {
    return realpathSync(entry);
  } catch {
    return entry;
  }
}

export function createContext(overrides: Partial<CliContext> = {}): CliContext {
  const env = overrides.env ?? process.env;
  const paths = overrides.paths ?? resolvePaths(env);
  const exec = overrides.exec ?? execFile;
  const now = overrides.now ?? (() => new Date());
  return {
    paths,
    env,
    exec,
    now,
    providers: overrides.providers ?? createProviders({ ...defaultProviderDeps(), exec, now }),
    logger: overrides.logger ?? new Logger(paths.logFile, now),
    launchd:
      overrides.launchd ??
      new LaunchdManager({
        exec,
        launchAgentsDir: paths.launchAgentsDir,
        uid: process.getuid?.() ?? 0,
        ...(env.AIWS_LAUNCHD_LABEL ? { label: env.AIWS_LAUNCHD_LABEL } : {}),
      }),
    systemTimeZone: overrides.systemTimeZone ?? detectSystemTimeZone(),
    nodePath: overrides.nodePath ?? process.execPath,
    cliEntry: overrides.cliEntry ?? resolveCliEntry(),
    out: overrides.out ?? ((line = '') => process.stdout.write(`${line}\n`)),
    err: overrides.err ?? ((line = '') => process.stderr.write(`${line}\n`)),
    isInteractive: overrides.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY),
  };
}
