import { rename } from 'node:fs/promises';
import { z } from 'zod';
import { readJsonFile, writeFileAtomic } from '../utils/fs.js';

/**
 * 実行状態（state.json）。トークンや会話内容は一切保存しない。
 */
const triggerRecordSchema = z.object({
  cycleKey: z.string(),
  at: z.string(),
  outcome: z.enum(['triggered', 'failed', 'skipped', 'missed']),
  reason: z.string(),
  manual: z.boolean().optional(),
});
export type TriggerRecord = z.infer<typeof triggerRecordSchema>;

const observedWindowSchema = z.object({
  resetsAt: z.string(),
  confidence: z.enum(['confirmed', 'estimated']),
  source: z.string(),
  observedAt: z.string(),
});
export type ObservedWindow = z.infer<typeof observedWindowSchema>;

const stateSchema = z.object({
  version: z.literal(1),
  providers: z
    .record(
      z.string(),
      z.object({
        records: z.array(triggerRecordSchema).default([]),
        lastWindow: observedWindowSchema.optional(),
      }),
    )
    .default({}),
  lastRun: z.object({ at: z.string(), kind: z.enum(['scheduled', 'manual']), summary: z.string() }).optional(),
});
export type AiwsState = z.infer<typeof stateSchema>;

const MAX_RECORDS = 60;

export function emptyState(): AiwsState {
  return { version: 1, providers: {} };
}

export interface LoadStateOptions {
  /**
   * 読めない state を検出したときに呼ばれる。指定した場合は、壊れたファイルを
   * `<file>.corrupt` に退避してから空の state で続行する（重複防止の記録が
   * 失われたことを呼び出し側がログに残せるように）。
   */
  onCorrupt?: (message: string) => Promise<void> | void;
}

export async function loadState(file: string, options: LoadStateOptions = {}): Promise<AiwsState> {
  let problem: string;
  try {
    const raw = await readJsonFile(file);
    if (raw === undefined) return emptyState();
    const parsed = stateSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    problem = 'unexpected format';
  } catch (err) {
    problem = (err as Error).message;
  }
  if (options.onCorrupt) {
    let where = '';
    try {
      await rename(file, `${file}.corrupt`);
      where = ` It was moved to ${file}.corrupt.`;
    } catch {
      /* 退避できなくても続行する */
    }
    await options.onCorrupt(
      `State file could not be read (${problem}); starting with empty state. Duplicate-run history for the current cycle may be lost.${where}`,
    );
  }
  return emptyState();
}

export async function saveState(file: string, state: AiwsState): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

function providerState(state: AiwsState, provider: string) {
  let p = state.providers[provider];
  if (!p) {
    p = { records: [] };
    state.providers[provider] = p;
  }
  return p;
}

export function addRecord(state: AiwsState, provider: string, record: TriggerRecord): void {
  const p = providerState(state, provider);
  p.records.push(record);
  if (p.records.length > MAX_RECORDS) p.records.splice(0, p.records.length - MAX_RECORDS);
}

export function setObservedWindow(state: AiwsState, provider: string, window: ObservedWindow): void {
  providerState(state, provider).lastWindow = window;
}

export function findRecord(state: AiwsState, provider: string, cycleKey: string): TriggerRecord | undefined {
  return state.providers[provider]?.records.find((r) => r.cycleKey === cycleKey);
}

/** このサイクルが既に何らかの形で処理済みか（成功・スキップ・失敗・取りこぼし） */
export function hasHandled(state: AiwsState, provider: string, cycleKey: string): boolean {
  return (state.providers[provider]?.records ?? []).some((r) => r.cycleKey === cycleKey);
}
