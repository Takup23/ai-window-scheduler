import { readCodexRateLimits, type RateLimitsResponseRaw, type ReadRateLimitsFn } from './codex-app-server.js';
import type {
  AIProvider,
  AuthStatus,
  InstallInfo,
  ProviderCapabilities,
  ProviderDeps,
  TriggerOptions,
  TriggerPlan,
  TriggerResult,
  UsageWindowStatus,
} from './types.js';
import { MINIMAL_PROMPT } from './types.js';
import { redact } from '../utils/redact.js';

/**
 * OpenAI Codex CLI アダプタ
 *
 * 検証結果（codex-cli 0.164.0, 2026-11）:
 * - 認証状態: `codex login status`（終了コード 0 = ログイン済み）。出力内容はログに残さない。
 * - 使用量窓: `codex app-server` の JSON-RPC メソッド `account/rateLimits/read`
 *   （CLI が生成する公式プロトコルスキーマに定義, app-server は experimental 扱い）。
 *   primary 窓 { usedPercent, windowDurationMins: 300, resetsAt(Unix 秒) } を返すことを実機で確認。
 *   → プロバイダ報告値（confirmed）として扱う。
 * - 最小リクエスト: `codex exec`（非対話）+ `--sandbox read-only` + `--disable shell_tool`
 *   `--disable unified_exec`（シェル実行ツールを無効化）+ `--ignore-user-config`（ユーザー設定の
 *   MCP サーバー等を読み込まない）+ `--ephemeral` + 空ディレクトリで実行。
 *   `--dangerously-bypass-approvals-and-sandbox` 等は使用しない。
 */
export const CODEX_CAPABILITIES: ProviderCapabilities = {
  usageWindow: 'provider-reported',
  trigger: true,
  windowMinutes: 300,
  windowSource: 'codex app-server account/rateLimits/read (primary.windowDurationMins = 300, observed 2026-11)',
  windowStartsOnFirstRequest: 'unverified',
  notes: [
    'Usage-window state is read through the official Codex CLI (app-server, marked experimental by OpenAI).',
    'Reading rate limits does not send a model request.',
    'After a trigger, aiws re-reads the provider-reported reset time to verify alignment.',
  ],
};

export class CodexProvider implements AIProvider {
  readonly id = 'codex' as const;
  readonly displayName = 'Codex CLI';
  readonly capabilities = CODEX_CAPABILITIES;

  constructor(
    private readonly deps: ProviderDeps,
    private readonly readRateLimits: ReadRateLimitsFn = readCodexRateLimits,
  ) {}

  async getInstallInfo(): Promise<InstallInfo> {
    const path = await this.deps.which('codex');
    if (!path) return { installed: false };
    const res = await this.deps.exec(path, ['--version'], { timeoutMs: 15000 });
    const version = res.code === 0 ? /(\d+\.\d+\.\d+)/.exec(res.stdout)?.[1] : undefined;
    return { installed: true, path, ...(version ? { version } : {}) };
  }

  async detectInstallation(): Promise<boolean> {
    return (await this.getInstallInfo()).installed;
  }

  async checkAuthentication(): Promise<AuthStatus> {
    const path = await this.deps.which('codex');
    if (!path) return { state: 'unknown', detail: 'Codex CLI is not installed' };
    const res = await this.deps.exec(path, ['login', 'status'], { timeoutMs: 15000 });
    if (res.spawnError || res.timedOut) {
      return { state: 'unknown', detail: res.timedOut ? 'login status timed out' : `could not run codex (${res.spawnError})` };
    }
    const text = `${res.stdout}\n${res.stderr}`;
    // "Not logged in" も /logged in/ にマッチするため、未ログインを先に判定する
    if (/not logged in/i.test(text)) return { state: 'unauthenticated', detail: 'Run `codex login`' };
    if (res.code === 0 && /logged in/i.test(text)) {
      const method = /using\s+(ChatGPT|an API key|API key)/i.exec(text)?.[1];
      return { state: 'authenticated', ...(method ? { method } : {}) };
    }
    if (res.code !== 0) return { state: 'unauthenticated', detail: `\`codex login status\` exited with code ${res.code}` };
    return { state: 'unknown', detail: 'unrecognized output from `codex login status`' };
  }

  async getUsageWindow(): Promise<UsageWindowStatus> {
    const path = await this.deps.which('codex');
    const source = 'codex app-server account/rateLimits/read';
    if (!path) return { state: 'unknown', confidence: 'unknown', source, detail: 'Codex CLI is not installed' };
    const res = await this.readRateLimits(path, 20000);
    if (!res.ok) return { state: 'unknown', confidence: 'unknown', source, detail: redact(res.error) };
    return interpretCodexRateLimits(res.data, this.deps.now());
  }

  async planMinimalRequest(options: TriggerOptions): Promise<TriggerPlan | null> {
    const executable = await this.deps.which('codex');
    if (!executable) return null;
    const args = [
      'exec',
      '--sandbox',
      'read-only',
      '--disable',
      'shell_tool',
      '--disable',
      'unified_exec',
      '--disable',
      'apps',
      '--disable',
      'browser_use',
      '--disable',
      'computer_use',
      '-c',
      'web_search="disabled"',
      '--ignore-user-config',
      '--ignore-rules',
      '--ephemeral',
      '--skip-git-repo-check',
      '--json',
      '--color',
      'never',
      '-C',
      options.cwd,
      ...(options.model ? ['--model', options.model] : []),
      MINIMAL_PROMPT,
    ];
    return {
      executable,
      args,
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
      prompt: MINIMAL_PROMPT,
      safeguards: [
        'Non-interactive mode (codex exec)',
        'Read-only sandbox (--sandbox read-only): no file writes, no network for commands',
        'Shell tools disabled (--disable shell_tool --disable unified_exec)',
        'Apps, browser and computer use disabled; web search disabled',
        'User config, MCP servers and exec rules ignored (--ignore-user-config --ignore-rules)',
        'Ephemeral session (not persisted)',
        `Runs in an empty directory outside any repository (${options.cwd})`,
        `Timeout ${Math.round(options.timeoutMs / 1000)}s`,
      ],
    };
  }

  async triggerMinimalRequest(options: TriggerOptions): Promise<TriggerResult> {
    const plan = await this.planMinimalRequest(options);
    if (!plan) {
      return { ok: false, exitCode: null, timedOut: false, durationMs: 0, error: 'codex executable not found', safeguardWarnings: [] };
    }
    const res = await this.deps.exec(plan.executable, plan.args, { cwd: plan.cwd, timeoutMs: plan.timeoutMs });
    const { warnings, failure } = inspectCodexEvents(res.stdout);
    let error: string | undefined;
    if (res.spawnError) error = `failed to start codex (${res.spawnError})`;
    else if (res.timedOut) error = `timed out after ${Math.round(plan.timeoutMs / 1000)}s`;
    else if (res.code !== 0) error = `codex exited with code ${res.code}${failure ? `: ${failure}` : ''}`;
    else if (failure) error = failure;
    return {
      ok: !error,
      exitCode: res.code,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
      ...(error ? { error } : {}),
      safeguardWarnings: warnings,
    };
  }
}

/**
 * account/rateLimits/read の結果を UsageWindowStatus に変換する。
 * 推測で値を作らない: 判断できない組み合わせは unknown を返す。
 */
export function interpretCodexRateLimits(data: RateLimitsResponseRaw, now: Date): UsageWindowStatus {
  const source = 'codex app-server account/rateLimits/read';
  const primary = data.rateLimits?.primary;
  if (!primary || typeof primary.usedPercent !== 'number') {
    return { state: 'unknown', confidence: 'unknown', source, detail: 'provider returned no primary rate-limit window' };
  }
  const base = {
    source,
    usedPercent: primary.usedPercent,
    ...(typeof primary.windowDurationMins === 'number' ? { windowDurationMinutes: primary.windowDurationMins } : {}),
  };
  const resetsAt = typeof primary.resetsAt === 'number' ? new Date(primary.resetsAt * 1000) : undefined;

  if (!resetsAt) {
    if (primary.usedPercent === 0) {
      return { ...base, state: 'inactive', confidence: 'confirmed', detail: 'no usage and no reset time reported' };
    }
    return { ...base, state: 'unknown', confidence: 'unknown', detail: 'usage reported without a reset time' };
  }
  if (resetsAt.getTime() <= now.getTime()) {
    return { ...base, state: 'inactive', confidence: 'confirmed', resetsAt, detail: 'previous window has already reset' };
  }
  if (primary.usedPercent > 0) {
    return { ...base, state: 'active', confidence: 'confirmed', resetsAt };
  }
  // 使用率 0% でリセット時刻が未来: 窓が始まったばかりか、窓がない状態の表現か判別できない
  return {
    ...base,
    state: 'unknown',
    confidence: 'unknown',
    resetsAt,
    detail: '0% used with a future reset time; cannot tell whether a window is in progress',
  };
}

/** `codex exec --json` のイベント列から、ツール使用の痕跡と失敗理由だけを抽出する */
export function inspectCodexEvents(stdout: string): { warnings: string[]; failure?: string } {
  const warnings = new Set<string>();
  let failure: string | undefined;
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let ev: { type?: string; item?: { type?: string }; error?: { message?: string }; message?: string };
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    const itemType = ev.item?.type;
    if (itemType && ['command_execution', 'file_change', 'mcp_tool_call', 'web_search'].includes(itemType)) {
      warnings.add(`model attempted a ${itemType} action`);
    }
    if (ev.type === 'turn.failed' || ev.type === 'error') {
      const msg = ev.error?.message ?? ev.message ?? ev.type;
      failure = redact(String(msg)).slice(0, 200);
    }
  }
  return { warnings: [...warnings], ...(failure ? { failure } : {}) };
}
