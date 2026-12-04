import path from 'node:path';
import type { AiwsPaths } from '../config/paths.js';
import { PROVIDER_IDS, type AiwsConfig, type ProviderId } from '../config/schema.js';
import type { AIProvider } from '../providers/types.js';
import { formatHHmm, type HHmm } from '../utils/time.js';
import { cycleParams } from './engine.js';
import { generatePlist, type LaunchdManager } from './launchd.js';
import { launchdTriggerTimes } from './window.js';

export interface ScheduleEnv {
  paths: AiwsPaths;
  providers: Record<ProviderId, AIProvider>;
  launchd: LaunchdManager;
  now: () => Date;
  systemTimeZone: string;
  /** 絶対パスの node 実行ファイル */
  nodePath: string;
  /** 絶対パスの aiws CLI エントリ（dist/cli.js） */
  cliEntry: string;
  /** plist に引き継ぐ環境変数（PATH など） */
  env: NodeJS.ProcessEnv;
}

export function enabledProviderIds(config: AiwsConfig): ProviderId[] {
  return PROVIDER_IDS.filter((id) => config.providers[id].enabled);
}

/** launchd に登録する起動時刻（システムのローカル時刻） */
export function scheduleTimes(config: AiwsConfig, env: Pick<ScheduleEnv, 'providers' | 'now' | 'systemTimeZone'>): HHmm[] {
  const all = new Map<string, HHmm>();
  for (const id of enabledProviderIds(config)) {
    for (const t of launchdTriggerTimes(env.now(), cycleParams(config, env.providers[id]), env.systemTimeZone)) {
      all.set(formatHHmm(t), t);
    }
  }
  return [...all.values()].sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
}

/** plist の環境変数: launchd の PATH は最小限なので、プロバイダ CLI を見つけられるよう引き継ぐ */
export function plistEnvironment(env: NodeJS.ProcessEnv, nodePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  const pathParts = new Set<string>([path.dirname(nodePath)]);
  for (const p of (env.PATH ?? '').split(path.delimiter)) if (p) pathParts.add(p);
  for (const p of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) pathParts.add(p);
  out.PATH = [...pathParts].join(path.delimiter);
  for (const key of [
    'AIWS_CONFIG_DIR',
    'AIWS_STATE_DIR',
    'XDG_CONFIG_HOME',
    'XDG_STATE_HOME',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'AIWS_FORCE_DRY_RUN',
  ]) {
    const v = env[key];
    if (v) out[key] = v;
  }
  return out;
}

export function buildPlist(config: AiwsConfig, env: ScheduleEnv): string {
  return generatePlist({
    label: env.launchd.label,
    programArguments: [env.nodePath, env.cliEntry, 'run'],
    times: scheduleTimes(config, env),
    stdoutPath: path.join(env.paths.logsDir, 'launchd.out.log'),
    stderrPath: path.join(env.paths.logsDir, 'launchd.err.log'),
    environment: plistEnvironment(env.env, env.nodePath),
    workingDirectory: env.paths.sandboxDir,
  });
}

export type ApplyResult = { action: 'installed' | 'disabled' | 'unchanged-disabled'; times: HHmm[] };

/**
 * 設定に合わせて LaunchAgent を更新する。
 * enabled かつ有効なプロバイダがあればインストール（更新）、なければ停止。
 */
export async function applySchedule(config: AiwsConfig, env: ScheduleEnv): Promise<ApplyResult> {
  const { mkdir } = await import('node:fs/promises');
  const ids = enabledProviderIds(config);
  if (!config.enabled || ids.length === 0) {
    if (await env.launchd.readInstalledPlist()) {
      await env.launchd.disable();
      return { action: 'disabled', times: [] };
    }
    return { action: 'unchanged-disabled', times: [] };
  }
  await mkdir(env.paths.logsDir, { recursive: true, mode: 0o700 });
  await mkdir(env.paths.sandboxDir, { recursive: true, mode: 0o700 });
  const plist = buildPlist(config, env);
  await env.launchd.install(plist);
  return { action: 'installed', times: scheduleTimes(config, env) };
}
