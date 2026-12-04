import { rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { runScheduled } from '../../scheduler/engine.js';
import { createMacNotifier } from '../../utils/notify.js';
import type { CliContext } from '../context.js';

const MAX_LAUNCHD_LOG_BYTES = 1024 * 1024;

/**
 * launchd の StandardOut/ErrorPath はローテーションされないため、
 * 1 MiB を超えたら .1 に退避する。launchd は次回起動時にパスを開き直すので、
 * 今回の実行中の出力は退避先に書かれ、次回から新しいファイルになる。
 */
export async function rotateLaunchdLogs(logsDir: string): Promise<void> {
  for (const name of ['launchd.out.log', 'launchd.err.log']) {
    const file = path.join(logsDir, name);
    try {
      if ((await stat(file)).size > MAX_LAUNCHD_LOG_BYTES) await rename(file, `${file}.1`);
    } catch {
      /* ファイルなし */
    }
  }
}

/** launchd から呼ばれる内部コマンド */
export async function runCommand(ctx: CliContext, opts: { dryRun?: boolean }): Promise<void> {
  await rotateLaunchdLogs(ctx.paths.logsDir);
  const dryRun = Boolean(opts.dryRun) || ctx.env.AIWS_FORCE_DRY_RUN === '1';
  const summary = await runScheduled({
    paths: ctx.paths,
    providers: ctx.providers,
    logger: ctx.logger,
    now: ctx.now,
    dryRun,
    // 通知は macOS のみ（launchd が使える環境と同じ条件）
    ...(ctx.launchd.isSupported() ? { notify: createMacNotifier(ctx.exec) } : {}),
  });
  ctx.out(`[${ctx.now().toISOString()}] ${summary.status}: ${summary.message}`);
  for (const r of summary.results) ctx.out(`  ${r.provider}: ${r.outcome} — ${r.message}`);
  if (summary.status === 'error') process.exitCode = 1;
}
