import { rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ExecFn } from '../utils/exec.js';
import { writeFileAtomic } from '../utils/fs.js';
import type { HHmm } from '../utils/time.js';

export const LAUNCHD_LABEL = 'dev.aiws.scheduler';

export interface PlistOptions {
  label: string;
  programArguments: string[];
  times: HHmm[];
  stdoutPath: string;
  stderrPath: string;
  environment: Record<string, string>;
  workingDirectory: string;
}

export function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const str = (v: string) => `<string>${escapeXml(v)}</string>`;

/**
 * LaunchAgent の plist を生成する。
 * - ProgramArguments は配列で渡すため、空白を含むパスもシェル解釈なしで扱われる
 * - RunAtLoad は false（ログイン時に予期せず実行しない）
 * - launchd は同じジョブを多重起動しない。加えて aiws 側でもロックを取る
 */
export function generatePlist(opts: PlistOptions): string {
  const [executable] = opts.programArguments;
  if (!executable || !path.isAbsolute(executable) || opts.programArguments.some((a) => a.length === 0)) {
    throw new Error('ProgramArguments must start with an absolute executable path and contain no empty arguments.');
  }
  if (opts.times.length === 0) throw new Error('At least one trigger time is required.');
  const intervals = opts.times
    .map(
      (t) =>
        `      <dict>\n        <key>Hour</key>\n        <integer>${t.hour}</integer>\n        <key>Minute</key>\n        <integer>${t.minute}</integer>\n      </dict>`,
    )
    .join('\n');
  const env = Object.entries(opts.environment)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `      <key>${escapeXml(k)}</key>\n      ${str(v)}`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    ${str(opts.label)}
    <key>ProgramArguments</key>
    <array>
${opts.programArguments.map((a) => `      ${str(a)}`).join('\n')}
    </array>
    <key>StartCalendarInterval</key>
    <array>
${intervals}
    </array>
    <key>RunAtLoad</key>
    <false/>
    <key>WorkingDirectory</key>
    ${str(opts.workingDirectory)}
    <key>StandardOutPath</key>
    ${str(opts.stdoutPath)}
    <key>StandardErrorPath</key>
    ${str(opts.stderrPath)}
    <key>EnvironmentVariables</key>
    <dict>
${env}
    </dict>
    <key>ProcessType</key>
    <string>Background</string>
  </dict>
</plist>
`;
}

export interface LaunchdDeps {
  exec: ExecFn;
  launchAgentsDir: string;
  uid: number;
  label?: string;
  platform?: NodeJS.Platform;
}

/** ユーザー権限の LaunchAgent を管理する（sudo 不要） */
export class LaunchdManager {
  readonly label: string;
  constructor(private readonly deps: LaunchdDeps) {
    this.label = deps.label ?? LAUNCHD_LABEL;
  }

  get plistPath(): string {
    return path.join(this.deps.launchAgentsDir, `${this.label}.plist`);
  }
  private get domain(): string {
    return `gui/${this.deps.uid}`;
  }
  private get serviceTarget(): string {
    return `${this.domain}/${this.label}`;
  }

  isSupported(): boolean {
    return (this.deps.platform ?? process.platform) === 'darwin';
  }

  async launchctlAvailable(): Promise<boolean> {
    if (!this.isSupported()) return false;
    const res = await this.deps.exec('/bin/launchctl', ['version'], { timeoutMs: 10000 });
    return !res.spawnError;
  }

  async readInstalledPlist(): Promise<string | null> {
    try {
      return await readFile(this.plistPath, 'utf8');
    } catch {
      return null;
    }
  }

  async isLoaded(): Promise<boolean> {
    if (!this.isSupported()) return false;
    const res = await this.deps.exec('/bin/launchctl', ['print', this.serviceTarget], { timeoutMs: 10000 });
    return res.code === 0;
  }

  /** plist を書き込み、読み込み直す（既存ジョブは置き換え） */
  async install(plist: string): Promise<void> {
    this.assertSupported();
    await writeFileAtomic(this.plistPath, plist, 0o644);
    await this.bootout();
    await this.launchctl(['enable', this.serviceTarget]);
    const res = await this.deps.exec('/bin/launchctl', ['bootstrap', this.domain, this.plistPath], { timeoutMs: 15000 });
    if (res.code !== 0) {
      throw new Error(`launchctl bootstrap failed (exit ${res.code}): ${res.stderr.trim() || res.spawnError || 'unknown error'}`);
    }
  }

  /** ジョブを停止・無効化する（plist は残す） */
  async disable(): Promise<void> {
    this.assertSupported();
    await this.bootout();
    await this.launchctl(['disable', this.serviceTarget]);
  }

  /** ジョブを停止して plist を削除する */
  async uninstall(): Promise<void> {
    this.assertSupported();
    await this.bootout();
    await rm(this.plistPath, { force: true });
  }

  private async bootout(): Promise<void> {
    // 未ロードの場合はエラーになるが問題ない
    await this.deps.exec('/bin/launchctl', ['bootout', this.serviceTarget], { timeoutMs: 15000 });
  }

  private async launchctl(args: string[]): Promise<void> {
    await this.deps.exec('/bin/launchctl', args, { timeoutMs: 15000 });
  }

  private assertSupported(): void {
    if (!this.isSupported()) throw new Error('launchd scheduling is only available on macOS.');
  }
}
