import { confirm as inquirerConfirm } from '@inquirer/prompts';
import { PROVIDER_IDS, type ProviderId } from '../../config/schema.js';
import { requireConfig } from '../../config/store.js';
import { executeTrigger, recordTriggerResult } from '../../scheduler/engine.js';
import { acquireLock } from '../../scheduler/lock.js';
import { loadState, saveState } from '../../scheduler/state.js';
import type { CliContext } from '../context.js';
import { c, fail, ok, warn } from '../ui.js';
import { describeWindow } from './status.js';
import { parseProviderId, UserError } from './shared.js';

export interface TriggerOptions {
  provider?: string;
  dryRun?: boolean;
  yes?: boolean;
}

export type ConfirmFn = (message: string) => Promise<boolean>;
const defaultConfirm: ConfirmFn = (message) => inquirerConfirm({ message, default: false });

/**
 * 手動トリガー。
 * --dry-run: プロバイダには一切接続せず、実行予定の内容のみ表示する
 * それ以外: 明示的な確認（または --yes）後に最小リクエストを送信する
 */
export async function triggerCommand(ctx: CliContext, opts: TriggerOptions, confirmFn: ConfirmFn = defaultConfirm): Promise<void> {
  const config = await requireConfig(ctx.paths.configFile);
  const only = parseProviderId(opts.provider);
  const ids: ProviderId[] = only ? [only] : PROVIDER_IDS.filter((id) => config.providers[id].enabled);
  if (ids.length === 0) throw new UserError('No providers are enabled. Use --provider claude|codex.');

  if (!opts.dryRun && !opts.yes && !ctx.isInteractive) {
    throw new UserError(
      'Manual triggering sends a real request to the provider. Re-run with --yes to confirm in non-interactive mode, or use --dry-run.',
    );
  }

  for (const id of ids) {
    const provider = ctx.providers[id];
    ctx.out(c.bold(provider.displayName));
    const plan = await provider.planMinimalRequest({
      cwd: ctx.paths.sandboxDir,
      timeoutMs: config.requestTimeoutSeconds * 1000,
      ...(config.providers[id].model ? { model: config.providers[id].model } : {}),
    });
    if (!plan) {
      ctx.out(fail(`${provider.displayName} is not installed; nothing to do.`));
      continue;
    }
    if (!provider.capabilities.trigger) {
      ctx.out(fail(`${provider.displayName} does not support safe minimal-request triggering.`));
      continue;
    }

    if (opts.dryRun) {
      ctx.out(`  Planned action: send one minimal request (prompt: "${plan.prompt}")`);
      ctx.out(`  Command: ${[plan.executable, ...plan.args].map(shellQuote).join(' ')}`);
      ctx.out(`  Working directory: ${plan.cwd}`);
      ctx.out('  Safeguards:');
      for (const s of plan.safeguards) ctx.out(`    - ${s}`);
      ctx.out(c.dim('  Dry run: the provider was not contacted.'));
      await ctx.logger.info('trigger.dry-run', 'Dry run: planned a minimal request without contacting the provider.', { provider: id });
      ctx.out('');
      continue;
    }

    // 未ログインなら送信しない（自動実行と同じ扱い）
    const auth = await provider.checkAuthentication();
    if (auth.state === 'unauthenticated') {
      ctx.out(fail(`  ${provider.displayName} is not logged in${auth.detail ? ` (${auth.detail})` : ''}. No request was sent.`));
      process.exitCode = 1;
      ctx.out('');
      continue;
    }

    const window = await provider.getUsageWindow();
    ctx.out(`  Current window: ${describeWindow(window, config.timezone)}`);
    if (window.state === 'active') {
      ctx.out(warn('  A usage window is already active. Sending a request now will NOT start a new window; it only consumes usage.'));
    }
    const proceed = opts.yes
      ? true
      : await confirmFn(`Send a minimal request to ${provider.displayName} now? This uses your plan's quota.`);
    if (!proceed) {
      ctx.out('  Cancelled.');
      continue;
    }

    const lock = await acquireLock(ctx.paths.lockFile);
    if (!lock) throw new UserError('Another aiws run is in progress. Try again shortly.');
    try {
      const deps = { paths: ctx.paths, providers: ctx.providers, logger: ctx.logger, now: ctx.now };
      const state = await loadState(ctx.paths.stateFile, {
        onCorrupt: async (msg) => {
          ctx.out(warn(`  ${msg}`));
          await ctx.logger.warn('state.corrupt', msg);
        },
      });
      const result = await executeTrigger(deps, config, provider);
      const after = await recordTriggerResult(deps, config, state, provider, `manual:${ctx.now().toISOString()}`, null, result, true);
      state.lastRun = { at: ctx.now().toISOString(), kind: 'manual', summary: `${id}:${result.ok ? 'triggered' : 'failed'}` };
      await saveState(ctx.paths.stateFile, state);
      if (result.ok) {
        ctx.out(ok(`  Minimal request completed in ${(result.durationMs / 1000).toFixed(1)}s.`));
        if (after) ctx.out(`  Window after request: ${describeWindow(after, config.timezone)}`);
        else
          ctx.out(
            c.dim(`  Reset time cannot be confirmed for ${provider.displayName}; estimate: +${provider.capabilities.windowMinutes} min.`),
          );
      } else {
        ctx.out(fail(`  Request failed: ${result.error}`));
        process.exitCode = 1;
      }
      for (const w of result.safeguardWarnings) ctx.out(warn(`  ${w}`));
    } finally {
      await lock.release();
    }
    ctx.out('');
  }
}

function shellQuote(arg: string): string {
  if (arg === '') return "''";
  return /^[A-Za-z0-9_\-./=:@]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}
