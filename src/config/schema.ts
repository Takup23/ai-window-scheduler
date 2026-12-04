import { z } from 'zod';
import { isValidHHmm, isValidTimeZone } from '../utils/time.js';
import { WEEKDAYS } from './days.js';

export const CONFIG_VERSION = 1;

export const PROVIDER_IDS = ['claude', 'codex'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

const hhmm = z.string().refine(isValidHHmm, { message: 'Must be a 24-hour time in HH:mm format (e.g. 08:00)' });

export const providerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** プロバイダ別の ready 時刻（未指定ならグローバル readyAt） */
  readyAt: hhmm.optional(),
  /** 最小リクエストに使うモデル（未指定ならプロバイダ側の既定値/アダプタ既定値） */
  model: z
    .string()
    .regex(/^[A-Za-z0-9._:\-[\]]+$/, 'Model names may only contain letters, digits and . _ : - [ ]')
    .max(100)
    .optional(),
});

export const triggerModeSchema = z.enum(['conservative', 'best-effort']);
export type TriggerMode = z.infer<typeof triggerModeSchema>;

export const configSchema = z.object({
  version: z.literal(CONFIG_VERSION),
  timezone: z.string().refine(isValidTimeZone, { message: 'Unknown IANA time zone (e.g. Asia/Tokyo)' }),
  readyAt: hhmm,
  /** トリガーする曜日（ready 時刻の日付の曜日, 設定タイムゾーン基準）。既定は毎日 */
  days: z
    .array(z.enum(WEEKDAYS))
    .min(1, 'Specify at least one day')
    .default([...WEEKDAYS]),
  /** 自動スケジュール実行の有効/無効 */
  enabled: z.boolean().default(false),
  /**
   * conservative: 使用量窓の状態を確認できない場合は自動トリガーしない（既定）
   * best-effort : 状態不明でもトリガーする（明示的なオプトイン）
   */
  triggerMode: triggerModeSchema.default('conservative'),
  providers: z
    .object({
      claude: providerConfigSchema.default({ enabled: false }),
      codex: providerConfigSchema.default({ enabled: false }),
    })
    .default({ claude: { enabled: false }, codex: { enabled: false } }),
  /** 失敗・取りこぼし・予期しないエラーを macOS 通知で知らせる */
  notifications: z.boolean().default(true),
  timingToleranceMinutes: z.number().int().min(1).max(60).default(10),
  requestTimeoutSeconds: z.number().int().min(10).max(600).default(120),
});

export type AiwsConfig = z.infer<typeof configSchema>;
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export function defaultConfig(timezone: string, readyAt = '08:00'): AiwsConfig {
  return configSchema.parse({ version: CONFIG_VERSION, timezone, readyAt });
}

export function providerReadyAt(config: AiwsConfig, id: ProviderId): string {
  return config.providers[id].readyAt ?? config.readyAt;
}
