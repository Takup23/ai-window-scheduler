import os from 'node:os';
import path from 'node:path';

/**
 * ファイル配置。XDG 環境変数と AIWS_* 環境変数（テスト用）で上書き可能。
 *   config: ~/.config/aiws/config.json
 *   state : ~/.local/state/aiws/state.json
 *   logs  : ~/.local/state/aiws/logs/
 */
export interface AiwsPaths {
  configDir: string;
  configFile: string;
  stateDir: string;
  stateFile: string;
  lockFile: string;
  logsDir: string;
  logFile: string;
  /** プロバイダ CLI を実行する空の作業ディレクトリ（リポジトリ外） */
  sandboxDir: string;
  launchAgentsDir: string;
}

export function resolvePaths(env: NodeJS.ProcessEnv = process.env): AiwsPaths {
  const home = env.HOME || os.homedir();
  const configDir = env.AIWS_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'aiws');
  const stateDir = env.AIWS_STATE_DIR || path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'aiws');
  const logsDir = path.join(stateDir, 'logs');
  return {
    configDir,
    configFile: path.join(configDir, 'config.json'),
    stateDir,
    stateFile: path.join(stateDir, 'state.json'),
    lockFile: path.join(stateDir, 'aiws.lock'),
    logsDir,
    logFile: path.join(logsDir, 'aiws.jsonl'),
    sandboxDir: path.join(stateDir, 'sandbox'),
    launchAgentsDir: env.AIWS_LAUNCH_AGENTS_DIR || path.join(home, 'Library', 'LaunchAgents'),
  };
}
