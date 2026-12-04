import { CONFIG_VERSION } from './schema.js';

type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;

/**
 * バージョン N → N+1 への変換関数。
 * 将来スキーマを変更する場合は CONFIG_VERSION を上げ、ここに変換を追加する。
 */
const MIGRATIONS: Record<number, Migration> = {
  // v0（version フィールドなしの試作形式）→ v1
  0: (raw) => {
    const out: Record<string, unknown> = { ...raw, version: 1 };
    // 旧形式: providers: ["claude", "codex"]
    if (Array.isArray(raw.providers)) {
      const list = raw.providers as unknown[];
      out.providers = {
        claude: { enabled: list.includes('claude') },
        codex: { enabled: list.includes('codex') },
      };
    }
    // 旧形式: toleranceMinutes
    if (typeof raw.toleranceMinutes === 'number' && out.timingToleranceMinutes === undefined) {
      out.timingToleranceMinutes = raw.toleranceMinutes;
      delete out.toleranceMinutes;
    }
    return out;
  },
};

export class ConfigMigrationError extends Error {}

export function migrateConfig(input: unknown): { config: unknown; migrated: boolean } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ConfigMigrationError('Configuration must be a JSON object.');
  }
  let raw = input as Record<string, unknown>;
  let version = typeof raw.version === 'number' ? raw.version : 0;
  if (version > CONFIG_VERSION) {
    throw new ConfigMigrationError(
      `Configuration version ${version} is newer than this aiws supports (${CONFIG_VERSION}). Please upgrade aiws.`,
    );
  }
  const startVersion = version;
  while (version < CONFIG_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) throw new ConfigMigrationError(`No migration available from config version ${version}.`);
    raw = step(raw);
    version += 1;
  }
  return { config: raw, migrated: version !== startVersion };
}
