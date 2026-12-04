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
 * Claude Code アダプタ
 *
 * 検証結果（Claude Code 2.1.314, 2026-11）:
 * - 認証状態: `claude auth status --json` の `loggedIn` / `authMethod` を使用（メール等は読まない）
 * - 使用量窓: 非対話でモデル呼び出しなしに読み取る公式手段は無い。
 *   公式ドキュメントでは statusline の `rate_limits.five_hour.resets_at` が対話セッション内でのみ提供される。
 *   よって getUsageWindow() は常に unknown を返す。
 * - 窓の長さ: Pro/Max プランは「5 時間のセッション制限」と週次制限（サポート記事）。
 *   ただし「最初のメッセージで窓が始まる」ことは公式に明記されていない → unverified。
 * - 最小リクエスト: `-p` 非対話モード + `--tools ""`（全組み込みツール無効）
 *   + `--permission-mode dontAsk`（プロンプトが必要な操作は自動拒否）
 *   + `--strict-mcp-config`（MCP サーバー読み込みなし）+ `--disable-slash-commands`
 *   + `--no-session-persistence`、空の作業ディレクトリで実行。
 *   `--dangerously-skip-permissions` 等の権限バイパスは使用しない。
 */
export const CLAUDE_CAPABILITIES: ProviderCapabilities = {
  usageWindow: 'none',
  trigger: true,
  windowMinutes: 300,
  windowSource: 'Anthropic support: Pro/Max plans have a five-hour session limit',
  windowStartsOnFirstRequest: 'unverified',
  notes: [
    'Claude Code exposes no non-interactive way to read the current usage window without sending a model request.',
    'Usage-window state is always reported as "unknown"; automatic triggering requires best-effort mode.',
    'Ultra plans may have no five-hour limit; aiws cannot detect this.',
  ],
};

/** トリガーに使う既定モデル（使用量の消費を最小化するため軽量モデル） */
export const CLAUDE_DEFAULT_MODEL = 'haiku';

export class ClaudeProvider implements AIProvider {
  readonly id = 'claude' as const;
  readonly displayName = 'Claude Code';
  readonly capabilities = CLAUDE_CAPABILITIES;

  constructor(private readonly deps: ProviderDeps) {}

  async getInstallInfo(): Promise<InstallInfo> {
    const path = await this.deps.which('claude');
    if (!path) return { installed: false };
    const res = await this.deps.exec(path, ['--version'], { timeoutMs: 15000 });
    const version = res.code === 0 ? /(\d+\.\d+\.\d+)/.exec(res.stdout)?.[1] : undefined;
    return { installed: true, path, ...(version ? { version } : {}) };
  }

  async detectInstallation(): Promise<boolean> {
    return (await this.getInstallInfo()).installed;
  }

  async checkAuthentication(): Promise<AuthStatus> {
    const path = await this.deps.which('claude');
    if (!path) return { state: 'unknown', detail: 'Claude Code is not installed' };
    const res = await this.deps.exec(path, ['auth', 'status', '--json'], { timeoutMs: 15000 });
    if (res.spawnError || res.timedOut) {
      return { state: 'unknown', detail: res.timedOut ? 'auth status timed out' : `could not run claude (${res.spawnError})` };
    }
    try {
      // 必要なフィールドだけ取り出す。email / orgId などは参照しない
      const parsed = JSON.parse(res.stdout) as { loggedIn?: unknown; authMethod?: unknown };
      if (parsed.loggedIn === true) {
        return { state: 'authenticated', ...(typeof parsed.authMethod === 'string' ? { method: parsed.authMethod } : {}) };
      }
      if (parsed.loggedIn === false) return { state: 'unauthenticated', detail: 'Run `claude auth login`' };
    } catch {
      /* JSON でない出力 */
    }
    return { state: 'unknown', detail: `unrecognized output from \`claude auth status\` (exit ${res.code})` };
  }

  async getUsageWindow(): Promise<UsageWindowStatus> {
    return {
      state: 'unknown',
      confidence: 'unknown',
      windowDurationMinutes: this.capabilities.windowMinutes,
      source: 'none',
      detail: 'Claude Code provides no supported non-interactive usage-window query',
    };
  }

  async planMinimalRequest(options: TriggerOptions): Promise<TriggerPlan | null> {
    const executable = await this.deps.which('claude');
    if (!executable) return null;
    const args = [
      '-p',
      MINIMAL_PROMPT,
      '--tools',
      '',
      '--permission-mode',
      'dontAsk',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--model',
      options.model ?? CLAUDE_DEFAULT_MODEL,
    ];
    return {
      executable,
      args,
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
      prompt: MINIMAL_PROMPT,
      safeguards: [
        'Non-interactive print mode (-p)',
        'All built-in tools disabled (--tools "")',
        'Permission prompts auto-denied (--permission-mode dontAsk)',
        'No MCP servers (--strict-mcp-config), no slash commands',
        'No session persistence',
        `Runs in an empty directory outside any repository (${options.cwd})`,
        `Timeout ${Math.round(options.timeoutMs / 1000)}s`,
      ],
    };
  }

  async triggerMinimalRequest(options: TriggerOptions): Promise<TriggerResult> {
    const plan = await this.planMinimalRequest(options);
    if (!plan) {
      return { ok: false, exitCode: null, timedOut: false, durationMs: 0, error: 'claude executable not found', safeguardWarnings: [] };
    }
    const res = await this.deps.exec(plan.executable, plan.args, { cwd: plan.cwd, timeoutMs: plan.timeoutMs });
    const warnings: string[] = [];
    let error: string | undefined;
    if (res.spawnError) error = `failed to start claude (${res.spawnError})`;
    else if (res.timedOut) error = `timed out after ${Math.round(plan.timeoutMs / 1000)}s`;
    else if (res.code !== 0) error = `claude exited with code ${res.code}`;

    // JSON 結果からエラー情報のみ取り出す。is_error=true のときの result はエラーメッセージ
    // （例: "Failed to authenticate: ..."）なので、マスク・切り詰めて理由として使う。
    // 成功時の応答本文はログに残さない。
    try {
      const parsed = JSON.parse(res.stdout) as { is_error?: unknown; subtype?: unknown; result?: unknown; permission_denials?: unknown };
      if (parsed.is_error === true) {
        const reason =
          typeof parsed.result === 'string' && parsed.result.trim()
            ? redact(parsed.result.trim()).slice(0, 200)
            : `claude reported an error (${String(parsed.subtype ?? 'unknown')})`;
        error = res.code !== 0 && !res.timedOut && !res.spawnError ? `claude exited with code ${res.code}: ${reason}` : (error ?? reason);
      }
      if (Array.isArray(parsed.permission_denials) && parsed.permission_denials.length > 0) {
        warnings.push(`model attempted ${parsed.permission_denials.length} tool call(s); all were denied`);
      }
    } catch {
      if (!error && res.code === 0) warnings.push('could not parse claude JSON output');
    }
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
