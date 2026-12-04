# AI Window Scheduler (aiws)

[![CI](https://github.com/Takup23/ai-window-scheduler/actions/workflows/ci.yml/badge.svg)](https://github.com/Takup23/ai-window-scheduler/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/ai-window-scheduler)](https://www.npmjs.com/package/ai-window-scheduler)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-brightgreen)
![macOS](https://img.shields.io/badge/platform-macOS-lightgrey)

[English](README.md) | [日本語](README.ja.md)

**Align the usage windows of your AI coding assistants with your working hours.**

Many AI coding plans meter usage in rolling windows (for example, a five-hour window that starts with your first request). If you start work at 08:00 but your window only begins when you send your first message, it may run out — and reset — in the middle of your day.

`aiws` schedules a single, minimal, sandboxed request (`Reply with OK.`) shortly before you start, so that a fresh window is available when you sit down — and it **only does so when the provider's state says it will help.**

> **aiws optimizes timing only. It does not increase, extend, or bypass any provider's usage quota.**

Supported providers (MVP): **Claude Code** and **OpenAI Codex CLI**, on **macOS** (launchd).

> **Project status: early (0.x).** Codex CLI support is verified against real requests; Claude Code support relies on an estimate because Claude Code exposes no usage-window state (see [Limitations](#limitations)). This is an independent open-source project and is **not affiliated with, endorsed by or sponsored by Anthropic or OpenAI**. *Claude* and *Claude Code* are trademarks of Anthropic; *Codex* and *OpenAI* are trademarks of OpenAI.

---

## Contents

1. [Installation](#installation)
2. [Quick start](#quick-start)
3. [Supported providers](#supported-providers)
4. [CLI command reference](#cli-command-reference)
5. [How usage-window scheduling works](#how-usage-window-scheduling-works)
6. [Limitations](#limitations)
7. [macOS sleep behavior](#macos-sleep-behavior)
8. [Security considerations](#security-considerations)
9. [Troubleshooting](#troubleshooting)
10. [Uninstalling](#uninstalling)
11. [Development](#development)
12. [Contributing](#contributing)

---

## Installation

Requirements: macOS, Node.js 22+, and at least one of the official provider CLIs, already logged in:

- Claude Code — `claude auth login`
- Codex CLI — `codex login`

```bash
npm install -g ai-window-scheduler
```

`aiws` never asks for API keys; it uses the CLIs' existing logins.

## Quick start

```bash
aiws init
```

```
AI Window Scheduler

? Select providers:
  ◉ Claude Code
  ◉ Codex CLI
? What time should your usage window be ready? (HH:mm) 08:00
? Timezone: Asia/Kuala_Lumpur
? When a provider's usage-window state is unknown: Skip the automatic trigger (conservative, recommended)
? Enable automatic scheduling? Yes

✓ Configuration saved successfully (~/.config/aiws/config.json).

Codex CLI
  Target ready time: 08:00
  Candidate trigger time: 03:00

✓ Scheduler installed (dev.aiws.scheduler); wakes at 03:00 (Asia/Kuala_Lumpur).
```

Then check everything:

```bash
aiws doctor
aiws status
```

Non-interactive setup is also possible. The LaunchAgent is only installed when `--enable` or `--yes` is passed:

```bash
aiws init --yes --ready-at 08:00 --providers codex --enable
```

## Supported providers

| | Claude Code | Codex CLI |
| --- | --- | --- |
| Verified version | 2.1.314 | 0.164.0 |
| Installation detection | `claude --version` | `codex --version` |
| Authentication check | `claude auth status --json` (`loggedIn`) | `codex login status` |
| Read current usage window | **Not available** → always `Unknown` | **Yes** — `codex app-server` → `account/rateLimits/read` (provider-confirmed) |
| Window length | 5 h (documented "five-hour session limit") | 5 h (`windowDurationMins: 300`, reported by the provider) |
| "Window starts at first request" | Not documented | Not documented (verified after each trigger by re-reading the reset time) |
| Default automatic trigger | Skipped (conservative mode) | Only when the provider confirms no active window |
| Minimal request | `claude -p` with all tools disabled | `codex exec` in a read-only sandbox with shell tools disabled |

Full research notes: [docs/providers.md](docs/providers.md).

**Claude Code note:** Claude Code does not offer a supported, non-interactive way to read the current usage window without sending a model request. Therefore `aiws` reports its state as `Unknown` and, in the default *conservative* mode, does **not** trigger it automatically. You can opt in to **best-effort** mode (`aiws schedule --mode best-effort`), in which `aiws` sends the minimal request at the trigger time without being able to verify the outcome. In conservative mode, `aiws status` shows Claude Code's reset estimate as *Unknown*; in best-effort mode it is always labeled *Estimated*.

## CLI command reference

| Command | Description |
| --- | --- |
| `aiws init` | Interactive setup wizard. Detects installed CLIs and the system time zone. Flags: `--ready-at`, `--days`, `--timezone`, `--providers`, `--mode`, `--enable/--no-enable`, `--yes`. |
| `aiws schedule [claude\|codex] --ready-at HH:mm` | Change the ready time (globally or per provider). Also `--days` (all providers), `--notifications on\|off`, `--tolerance <min>` (1–60) and `--mode conservative\|best-effort`. Updates the LaunchAgent if scheduling is enabled. |
| `aiws status [--offline] [--json]` | Provider installation, authentication, current window (with confidence), next trigger, last result, missed runs. `--offline` skips provider queries; `--json` prints machine-readable output (ISO 8601 UTC times). |
| `aiws doctor` | Diagnoses Node.js, OS, CLIs, authentication, configuration, launchd, LaunchAgent freshness and log permissions, with fixes. |
| `aiws logs [--tail N] [--provider id] [--debug] [--json]` | Recent scheduler activity (default 20 entries). |
| `aiws trigger [--provider id] [--dry-run] [--yes]` | Manually start a window now. Asks for confirmation unless `--yes`. `--dry-run` prints the exact command and safeguards **without contacting the provider**. |
| `aiws enable` | Enable automatic scheduling (installs/loads the LaunchAgent). |
| `aiws disable` | Stop automatic scheduling (unloads the LaunchAgent, keeps it on disk). |
| `aiws uninstall-scheduler` | Remove the LaunchAgent. Configuration and logs are kept. |

None of these commands uninstall the provider CLIs or touch their authentication.

### Files

| Path | Content |
| --- | --- |
| `~/.config/aiws/config.json` | Configuration (validated with Zod, written atomically, mode 0600) |
| `~/.local/state/aiws/state.json` | Trigger history and last known reset times. An unreadable file is moved to `state.json.corrupt` and a warning is logged. |
| `~/.local/state/aiws/logs/aiws.jsonl` | Activity log (JSON Lines, redacted, rotated at 1 MiB) |
| `~/Library/LaunchAgents/dev.aiws.scheduler.plist` | User-level LaunchAgent |

`XDG_CONFIG_HOME` / `XDG_STATE_HOME` are honored.

### Configuration

```json
{
  "version": 1,
  "timezone": "Asia/Kuala_Lumpur",
  "readyAt": "08:00",
  "days": ["mon", "tue", "wed", "thu", "fri"],
  "enabled": true,
  "triggerMode": "conservative",
  "providers": {
    "claude": { "enabled": true },
    "codex": { "enabled": true, "readyAt": "09:00" }
  },
  "notifications": true,
  "timingToleranceMinutes": 10,
  "requestTimeoutSeconds": 120
}
```

`days` selects the days on which a window should be ready, judged by the **date of the ready time** in your configured time zone (so with `readyAt` 02:00 and `mon`, the trigger fires on Sunday evening). It defaults to every day. Set it with `--days`, which accepts `daily`, `weekdays`, `weekends`, lists such as `mon,wed,fri` and ranges such as `mon-fri` or `fri-mon`. On other days the LaunchAgent still wakes but exits without contacting any provider, and nothing is recorded as missed.

`notifications` (default `true`) shows a macOS notification when a scheduled run newly records a failed request, a missed trigger or an unexpected error — several providers are combined into one notification, and the same missed trigger is never reported twice. Successful runs and skips are silent. Turn it off with `aiws schedule --notifications off`.

Optional per-provider keys: `readyAt` (override) and `model` (model used for the minimal request; Claude defaults to `haiku`, Codex uses its own default). You normally never need to edit this file.

## How usage-window scheduling works

```
Target ready time   08:00
Window length       5 h  (provider-specific)
Candidate trigger   03:00 = 08:00 − 5 h
```

1. **Planning.** For each enabled provider, `aiws` computes the trigger instant as *ready time − window length* in **real elapsed time** in your configured time zone (so DST nights still produce exactly five hours). The LaunchAgent is registered for the corresponding wall-clock time(s) in the system time zone. If DST or a time-zone difference means the wall-clock time varies during the year, every variant is registered; runs that are not due exit immediately.
2. **At the trigger time** (`aiws run`, invoked by launchd):
   1. Load and validate the configuration; stop if scheduling is disabled.
   2. Take a lock (no overlapping runs).
   3. Check that the run is within `±timingToleranceMinutes` of the trigger. If it is later than that (e.g. the Mac was asleep), record a **missed** run and **send nothing**.
   4. Skip if this window was already handled (duplicate prevention).
   5. Check installation and authentication.
   6. Read the provider's usage window:
      - **Active window ending near the ready time** → skip (already aligned).
      - **Active window ending at another time** → skip (a request would not start a new window).
      - **Provider confirms no active window** → send the minimal request.
      - **Unknown** → skip in *conservative* mode; send only in opt-in *best-effort* mode, and never while a window that aiws itself started (for example with `aiws trigger`) should still be running.
   7. Record the result. For Codex, re-read the provider-reported reset time to verify the alignment; if it differs from the ready time by more than the tolerance, a `trigger.misaligned` warning is logged.
   8. If the request failed, retry **once** after 30 seconds — only if the retry still falls within the tolerance, the CLI is still logged in, and (for Codex) the provider does not already report an active window.

Each provider is processed independently: an unexpected error in one provider is recorded as `error` and does not affect the others, and state is saved after each provider.

`aiws status` labels every reset time as **Provider-confirmed**, **Estimated (local calculation)** or **Unknown**. It never shows usage percentages that the provider did not report.

## Limitations

- **macOS only** for automatic scheduling (launchd). Other commands work on Linux.
- **Claude Code state is unknown.** No supported non-interactive query exists, so automatic Claude triggers are off unless you opt in to best-effort mode, and their resulting reset times are estimates.
- **Window semantics are provider-controlled** and may change without notice. Neither provider documents that the window starts with the first request; aiws therefore checks (Codex) or labels as estimate (Claude).
- **Codex usage data comes from `codex app-server`,** which OpenAI marks as experimental. If its output changes, aiws falls back to `Unknown` and skips.
- A codex response of `0%` used together with a future reset time is ambiguous and treated as `Unknown`.
- Plans without a five-hour window (e.g. weekly-only plans) gain nothing from aiws.
- The minimal request consumes a small amount of your quota each day it runs.
- If you upgrade Node.js or move the aiws installation, run `aiws enable` again (`aiws doctor` detects this).

## macOS sleep behavior

- **launchd does not wake a sleeping Mac.** If the Mac is asleep at the trigger time, launchd runs the job once after wake. aiws then detects that the trigger is late, records a *missed* run and **does not send a delayed request** — a late request would make the window end after your ready time.
- If the Mac is shut down, the run is simply missed; the LaunchAgent is reloaded automatically at your next login.
- To make triggers reliable, keep the Mac awake at the trigger time, for example with a scheduled wake (requires administrator rights, run it yourself):

  ```bash
  sudo pmset repeat wakeorpoweron MTWRFSU 02:55:00
  ```

  aiws never changes power settings for you.
- `aiws doctor` checks this: it passes when system sleep is disabled (`sleep 0`) or a repeating wake is scheduled up to 30 minutes before each trigger time, and otherwise warns with the `pmset` command to run. Only the time of the repeating wake is checked, not its days.

## Security considerations

- aiws **never reads, stores or prints provider tokens** and never modifies provider authentication files. It only invokes the official CLIs.
- No private endpoints are called and aiws makes no network requests of its own.
- Subprocesses are spawned without a shell (argument arrays), with timeouts.
- Minimal requests run in an empty directory (`~/.local/state/aiws/sandbox`) outside any repository:
  - **Claude Code:** `-p` non-interactive, `--tools ""` (all built-in tools disabled), `--permission-mode dontAsk`, `--strict-mcp-config`, `--disable-slash-commands`, `--no-session-persistence`.
  - **Codex CLI:** `exec`, `--sandbox read-only`, `--disable shell_tool --disable unified_exec`, apps/browser/computer-use and web search disabled, `--ignore-user-config --ignore-rules`, `--ephemeral`.
  - Dangerous flags (`--dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`, `bypassPermissions`, …) are never used.
  - Any attempted tool use reported by the CLI is logged as a safeguard warning.
- Logs never contain model responses; messages are passed through a redactor.
- Config, state and logs use mode `0600`.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `aiws: command not found` | Ensure npm's global bin directory is on your `PATH` (`npm prefix -g`). |
| `Claude Code is not logged in` | Run `claude auth login`. |
| `Codex CLI is not logged in` | Run `codex login`. |
| Status shows *Scheduler: Enabled in config but LaunchAgent is not loaded* | Run `aiws enable`. |
| `LaunchAgent is out of date` | Run `aiws enable` (happens after upgrading Node or aiws). |
| Logs show *Missed trigger* | The Mac was asleep/off. See [macOS sleep behavior](#macos-sleep-behavior). |
| Logs show *A usage window is already active* | You (or another tool) used the provider before the trigger time; nothing to do. |
| Claude never triggers | Expected in conservative mode. Use `aiws schedule --mode best-effort` if you accept unverified triggers. |
| Want to see what would be sent | `aiws trigger --dry-run` |

Detailed run output from launchd is in `~/.local/state/aiws/logs/launchd.out.log` / `launchd.err.log`.

## Uninstalling

Remove the LaunchAgent **before** uninstalling the package. Otherwise launchd keeps a job that points at a file that no longer exists and fails at every trigger time.

```bash
aiws uninstall-scheduler
```

```bash
npm uninstall -g ai-window-scheduler
```

Configuration, state and logs are kept. To remove them too (this cannot be undone):

```bash
rm -r ~/.config/aiws ~/.local/state/aiws
```

If you already uninstalled the package, remove the leftover job manually:

```bash
launchctl bootout gui/$(id -u)/dev.aiws.scheduler; rm ~/Library/LaunchAgents/dev.aiws.scheduler.plist
```

If you set `AIWS_CONFIG_DIR`, `AIWS_STATE_DIR` or the XDG variables, use those directories instead. aiws never changed your power settings; remove any `pmset repeat` schedule you added yourself with `sudo pmset repeat cancel`.

## Development

```bash
npm install
npm run check        # typecheck + lint + format check + tests + build
npm run coverage
node dist/cli.js --help
```

Tests never contact real providers; subprocesses are mocked. See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/publishing.md](docs/publishing.md).

## Contributing

Issues and pull requests are welcome — please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
