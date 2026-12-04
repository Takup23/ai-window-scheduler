# Contributing

Thanks for your interest in improving AI Window Scheduler!

## Development setup

```bash
git clone https://github.com/Takup23/ai-window-scheduler.git
cd ai-window-scheduler
npm install
npm run check      # typecheck + lint + format check + tests + build
```

Requirements: Node.js 22+, npm. macOS is needed only to exercise launchd for real; all tests run on Linux too.

Useful scripts:

| Script | Purpose |
| --- | --- |
| `npm test` | Run the Vitest suite |
| `npm run coverage` | Tests with coverage |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint (typescript-eslint recommended rules) |
| `npm run format` / `npm run format:check` | Format with Prettier / check formatting (CI runs the check) |
| `npm run build` | Bundle `dist/cli.js` and `dist/index.js` with tsup |

Run the CLI from source after building: `node dist/cli.js status`.

## Testing against real files without touching your setup

```bash
export AIWS_CONFIG_DIR=/tmp/aiws-dev/config
export AIWS_STATE_DIR=/tmp/aiws-dev/state
export AIWS_LAUNCHD_LABEL=dev.aiws.scheduler.dev   # separate LaunchAgent
export AIWS_FORCE_DRY_RUN=1                        # scheduled runs never send requests
```

## Ground rules

- **Never send real paid AI requests from tests.** Provider subprocesses must be mocked (see `tests/helpers.ts`).
- **Never invent provider APIs or CLI flags.** Every provider behaviour must be verified against the installed CLI (`--help`) or official documentation, and documented in `docs/providers.md` with the CLI version you checked.
- **If state cannot be determined, return `unknown`.** Do not fabricate usage percentages or reset times.
- Keep dependencies minimal; no databases, servers or Docker.
- Prefer small, focused pull requests with tests. Update `CHANGELOG.md` under *Unreleased*.

## Adding a provider

1. Create `src/providers/<id>.ts` implementing `AIProvider` (`src/providers/types.ts`).
2. Fill in `capabilities` honestly (`usageWindow`, `trigger`, `windowMinutes`, `windowSource`).
3. Add the id to `PROVIDER_IDS` in `src/config/schema.ts` and register it in `src/providers/registry.ts`.
4. Add tests with a fake `exec`, and document findings in `docs/providers.md`.
