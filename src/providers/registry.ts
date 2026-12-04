import type { ProviderId } from '../config/schema.js';
import { execFile, which } from '../utils/exec.js';
import { ClaudeProvider } from './claude.js';
import { CodexProvider } from './codex.js';
import type { AIProvider, ProviderDeps } from './types.js';

export function defaultProviderDeps(): ProviderDeps {
  return { exec: execFile, which, now: () => new Date() };
}

export function createProviders(deps: ProviderDeps = defaultProviderDeps()): Record<ProviderId, AIProvider> {
  return {
    claude: new ClaudeProvider(deps),
    codex: new CodexProvider(deps),
  };
}
