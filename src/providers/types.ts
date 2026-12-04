import type { ExecFn, WhichFn } from '../utils/exec.js';

export type AuthState = 'authenticated' | 'unauthenticated' | 'unknown';

export interface AuthStatus {
  state: AuthState;
  /** 認証方式の種類（例: "claude.ai", "ChatGPT"）。資格情報そのものは含めない */
  method?: string;
  detail?: string;
}

/**
 * 使用量窓の信頼度
 * - confirmed: プロバイダが公式手段で報告した値
 * - estimated: aiws がローカルで計算した推定値
 * - unknown  : 判定できない
 */
export type Confidence = 'confirmed' | 'estimated' | 'unknown';

export interface UsageWindowStatus {
  /** active: 窓が進行中 / inactive: 進行中の窓なし / unknown: 判定不能 */
  state: 'active' | 'inactive' | 'unknown';
  confidence: Confidence;
  /** 窓のリセット時刻（プロバイダ報告値の場合のみ confirmed） */
  resetsAt?: Date;
  windowDurationMinutes?: number;
  /** プロバイダが報告した使用率（％）。推定値は絶対に入れない */
  usedPercent?: number;
  /** 取得元の説明（例: "codex app-server account/rateLimits/read"） */
  source: string;
  detail?: string;
}

export interface TriggerResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** 失敗理由（機密情報は含めない） */
  error?: string;
  /** セーフガード違反の検出（例: AI がツールを使おうとした） */
  safeguardWarnings: string[];
}

export interface TriggerPlan {
  executable: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  prompt: string;
  safeguards: string[];
}

export interface ProviderCapabilities {
  /** 使用量窓を読み取る公式手段 */
  usageWindow: 'provider-reported' | 'none';
  /** 非対話の最小リクエストを安全に実行できるか */
  trigger: boolean;
  /** 文書化された窓の長さ（分） */
  windowMinutes: number;
  /** 窓の長さの根拠 */
  windowSource: string;
  /** 「最初のリクエストで窓が始まる」挙動が公式に確認されているか */
  windowStartsOnFirstRequest: 'documented' | 'observed' | 'unverified';
  notes: string[];
}

export interface InstallInfo {
  installed: boolean;
  path?: string;
  version?: string;
}

export interface TriggerOptions {
  cwd: string;
  timeoutMs: number;
  model?: string;
}

export interface AIProvider {
  id: 'claude' | 'codex';
  displayName: string;
  capabilities: ProviderCapabilities;

  detectInstallation(): Promise<boolean>;
  getInstallInfo(): Promise<InstallInfo>;
  checkAuthentication(): Promise<AuthStatus>;
  getUsageWindow(): Promise<UsageWindowStatus>;
  /** 実行内容（ドライラン表示用）。プロバイダには接続しない */
  planMinimalRequest(options: TriggerOptions): Promise<TriggerPlan | null>;
  triggerMinimalRequest(options: TriggerOptions): Promise<TriggerResult>;
}

export interface ProviderDeps {
  exec: ExecFn;
  which: WhichFn;
  now: () => Date;
}

/** 最小リクエストのプロンプト */
export const MINIMAL_PROMPT = 'Reply with OK.';
