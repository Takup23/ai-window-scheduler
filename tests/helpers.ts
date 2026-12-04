import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolvePaths, type AiwsPaths } from '../src/config/paths.js';
import { configSchema, type AiwsConfig } from '../src/config/schema.js';
import type {
  AIProvider,
  AuthStatus,
  ProviderCapabilities,
  TriggerOptions,
  TriggerPlan,
  TriggerResult,
  UsageWindowStatus,
} from '../src/providers/types.js';
import type { ExecFn, ExecResult } from '../src/utils/exec.js';

export async function makeTempPaths(): Promise<{ paths: AiwsPaths; cleanup: () => Promise<void>; root: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aiws test '));
  const paths = resolvePaths({
    HOME: root,
    AIWS_CONFIG_DIR: path.join(root, 'config dir'),
    AIWS_STATE_DIR: path.join(root, 'state dir'),
    AIWS_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
  });
  return { paths, root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

export function makeConfig(overrides: Partial<AiwsConfig> = {}): AiwsConfig {
  return configSchema.parse({
    version: 1,
    timezone: 'Asia/Kuala_Lumpur',
    readyAt: '08:00',
    enabled: true,
    triggerMode: 'conservative',
    providers: { claude: { enabled: false }, codex: { enabled: true } },
    timingToleranceMinutes: 10,
    ...overrides,
  });
}

export function execResult(partial: Partial<ExecResult> = {}): ExecResult {
  return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial };
}

/** コマンド別に応答を返すフェイク exec。呼び出し履歴を記録する */
export function fakeExec(handler: (file: string, args: readonly string[]) => Partial<ExecResult> | undefined) {
  const calls: Array<{ file: string; args: string[]; cwd?: string; timeoutMs?: number }> = [];
  const exec: ExecFn = async (file, args, options) => {
    calls.push({
      file,
      args: [...args],
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
    return execResult(handler(file, args) ?? {});
  };
  return { exec, calls };
}

export const testCapabilities = (overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities => ({
  usageWindow: 'provider-reported',
  trigger: true,
  windowMinutes: 300,
  windowSource: 'test',
  windowStartsOnFirstRequest: 'unverified',
  notes: [],
  ...overrides,
});

/** テスト用のプロバイダ。実際の CLI は呼ばない */
export class FakeProvider implements AIProvider {
  installed = true;
  auth: AuthStatus = { state: 'authenticated' };
  windows: UsageWindowStatus[] = [{ state: 'inactive', confidence: 'confirmed', source: 'fake' }];
  triggerResult: TriggerResult = { ok: true, exitCode: 0, timedOut: false, durationMs: 10, safeguardWarnings: [] };
  triggerCalls: TriggerOptions[] = [];
  usageCalls = 0;
  capabilities: ProviderCapabilities;

  constructor(
    readonly id: 'claude' | 'codex',
    capabilities: Partial<ProviderCapabilities> = {},
    readonly displayName = id === 'claude' ? 'Claude Code' : 'Codex CLI',
  ) {
    this.capabilities = testCapabilities(capabilities);
  }
  async detectInstallation() {
    return this.installed;
  }
  async getInstallInfo() {
    return this.installed ? { installed: true, path: `/fake/${this.id}`, version: '1.0.0' } : { installed: false };
  }
  async checkAuthentication() {
    return this.auth;
  }
  async getUsageWindow() {
    const w = this.windows[Math.min(this.usageCalls, this.windows.length - 1)]!;
    this.usageCalls++;
    return w;
  }
  async planMinimalRequest(options: TriggerOptions): Promise<TriggerPlan | null> {
    if (!this.installed) return null;
    return {
      executable: `/fake/${this.id}`,
      args: ['-p', 'Reply with OK.'],
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
      prompt: 'Reply with OK.',
      safeguards: ['fake'],
    };
  }
  async triggerMinimalRequest(options: TriggerOptions) {
    this.triggerCalls.push(options);
    return this.triggerResult;
  }
}
