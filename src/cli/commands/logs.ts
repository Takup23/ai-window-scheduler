import { readLogs } from '../../utils/logger.js';
import type { CliContext } from '../context.js';
import { c } from '../ui.js';
import { parseProviderId, UserError } from './shared.js';

export async function logsCommand(
  ctx: CliContext,
  opts: { tail?: string; provider?: string; debug?: boolean; json?: boolean },
): Promise<void> {
  const tail = opts.tail === undefined ? 20 : Number(opts.tail);
  if (!Number.isInteger(tail) || tail < 1) throw new UserError('--tail must be a positive integer.');
  const provider = parseProviderId(opts.provider);
  const entries = await readLogs(ctx.paths.logFile, { tail, ...(provider ? { provider } : {}), includeDebug: Boolean(opts.debug) });
  if (opts.json) {
    for (const e of entries) ctx.out(JSON.stringify(e));
    return;
  }
  if (entries.length === 0) {
    ctx.out(c.dim(`No log entries yet (${ctx.paths.logFile}).`));
    return;
  }
  for (const e of entries) {
    const level =
      e.level === 'error' ? c.red('ERROR') : e.level === 'warn' ? c.yellow('WARN ') : e.level === 'debug' ? c.dim('DEBUG') : 'INFO ';
    const prov = e.provider ? c.cyan(`[${e.provider}] `) : '';
    ctx.out(`${c.dim(e.ts)} ${level} ${prov}${e.message}`);
  }
}
