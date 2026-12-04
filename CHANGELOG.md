# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - Unreleased (first public release)

### Added

- `aiws init` interactive setup wizard with provider detection, HH:mm validation, system time-zone detection and day-of-week selection.
- Commands: `schedule`, `status` (with `--offline` and `--json`), `doctor`, `logs`, `trigger` (with `--dry-run`), `enable`, `disable`, `uninstall-scheduler`.
- Claude Code adapter (usage-window state reported as `unknown`; best-effort triggering is opt-in).
- Codex CLI adapter reading provider-confirmed rate-limit windows through `codex app-server` (`account/rateLimits/read`).
- macOS user-level LaunchAgent (`dev.aiws.scheduler`) generated programmatically; DST- and time-zone-aware trigger times.
- Conservative decision engine: skips active windows, unknown state (unless best-effort), windows that aiws itself started, duplicate runs, missed (late) triggers and days that are not selected.
- One retry of a failed minimal request when it still falls within the timing tolerance; per-provider error isolation.
- Post-trigger verification for Codex: a `trigger.misaligned` warning when the reported reset time is not aligned with the ready time.
- macOS notifications for failed requests, missed triggers and unexpected errors (on by default, `aiws schedule --notifications off`).
- `aiws doctor` checks of CLIs, logins, configuration, the LaunchAgent and the macOS wake schedule (`pmset`).
- Atomic config/state writes, Zod validation, config migrations, a race-safe lock file, quarantine of unreadable state, log redaction and log rotation.
