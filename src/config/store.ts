import { readJsonFile, writeFileAtomic } from '../utils/fs.js';
import { migrateConfig } from './migrate.js';
import { configSchema, type AiwsConfig } from './schema.js';

export class ConfigError extends Error {}

export type LoadConfigResult =
  { status: 'ok'; config: AiwsConfig; migrated: boolean } | { status: 'missing' } | { status: 'invalid'; error: string };

export async function loadConfig(file: string): Promise<LoadConfigResult> {
  let raw: unknown;
  try {
    raw = await readJsonFile(file);
  } catch (err) {
    return { status: 'invalid', error: `Cannot read ${file}: ${(err as Error).message}` };
  }
  if (raw === undefined) return { status: 'missing' };
  try {
    const { config, migrated } = migrateConfig(raw);
    const parsed = configSchema.safeParse(config);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
      return { status: 'invalid', error: `Invalid configuration in ${file}:\n${issues.join('\n')}` };
    }
    if (migrated) await saveConfig(file, parsed.data);
    return { status: 'ok', config: parsed.data, migrated };
  } catch (err) {
    return { status: 'invalid', error: (err as Error).message };
  }
}

/** 設定を読み込み、存在しない/不正な場合は分かりやすいエラーを投げる */
export async function requireConfig(file: string): Promise<AiwsConfig> {
  const result = await loadConfig(file);
  if (result.status === 'ok') return result.config;
  if (result.status === 'missing') throw new ConfigError('aiws is not configured yet. Run `aiws init` first.');
  throw new ConfigError(`${result.error}\nFix the file or run \`aiws init\` to recreate it.`);
}

export async function saveConfig(file: string, config: AiwsConfig): Promise<void> {
  const validated = configSchema.parse(config);
  await writeFileAtomic(file, `${JSON.stringify(validated, null, 2)}\n`, 0o600);
}
