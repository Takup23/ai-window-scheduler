# Provider compatibility findings

Research performed on 2026-11-21 on macOS 27.0.1 (Apple Silicon). Re-verify whenever a provider CLI is upgraded.

## Claude Code (verified: 2.1.314)

### Sources
- `claude --help`, `claude auth status --help` (installed CLI)
- Official docs: code.claude.com — *Status line*, *Headless / print mode*, *CLI reference*
- Anthropic support article *Using Claude Code with your Pro or Max plan*

### Findings

| Capability | Status | Detail |
| --- | --- | --- |
| Installation | Supported | `claude --version` → `2.1.314 (Claude Code)` |
| Authentication | Supported | `claude auth status --json` returns `loggedIn` and `authMethod`. aiws reads **only** these two fields (the output also contains email and organization data, which aiws ignores). |
| Read usage window without a model request | **Not supported** | No CLI command exists. The statusline JSON contains `rate_limits.five_hour.used_percentage` / `resets_at`, but only inside an interactive session and only after the first API response. `/usage` and `/status` are interactive-only. |
| Print-mode rate-limit events | Not documented | The headless docs list no rate-limit event with reset timestamps; aiws does not parse undocumented events. |
| Window length | Documented | Pro/Max: "a five-hour session limit and a weekly limit". Ultra: weekly only. |
| Window starts with first message | **Not documented** | Treated as unverified. |
| Non-interactive request | Supported | `-p`, `--tools ""`, `--permission-mode dontAsk`, `--strict-mcp-config`, `--disable-slash-commands`, `--no-session-persistence`, `--output-format json`, `--model`. |
| `--max-turns` | Not used | Documented on the web reference but absent from the installed CLI's `--help`; not needed because all tools are disabled. |

### aiws behavior
- `getUsageWindow()` always returns `{ state: "unknown", confidence: "unknown" }`.
- Automatic triggers are skipped in conservative mode; best-effort mode is an explicit opt-in.
- After a best-effort trigger, the reset time is stored as an *estimate* (trigger time + 300 min).

### Observation during development
In the development environment, `claude auth status --json` returned `loggedIn: true` at one point and `loggedIn: false` minutes later without any user action (the environment was itself a managed Claude session). aiws reports whatever the CLI returns.

## OpenAI Codex CLI (verified: codex-cli 0.164.0)

### Sources
- `codex --help`, `codex exec --help`, `codex login --help`, `codex features list`
- `codex app-server generate-json-schema` (protocol schema shipped with the CLI)
- Live read-only query of `account/rateLimits/read` (no model request)

### Findings

| Capability | Status | Detail |
| --- | --- | --- |
| Installation | Supported | `codex --version` → `codex-cli 0.164.0` |
| Authentication | Supported | `codex login status` → `Logged in using ChatGPT`, exit 0 |
| Read usage window | **Supported (experimental API)** | `codex app-server` (JSON-RPC over stdio): `initialize` → `initialized` → `account/rateLimits/read`. Response `rateLimits.primary = { usedPercent, windowDurationMins: 300, resetsAt: <unix seconds> }`, plus a weekly `secondary` window (10080 min). OpenAI marks `app-server` as experimental. |
| App-server stdin behavior | Note | Closing stdin before the response arrives makes the server exit without answering; aiws keeps stdin open until it receives the reply. |
| Window length | Provider-reported | `windowDurationMins: 300` |
| Window starts with first request | **Not documented** | aiws re-reads `resetsAt` after each trigger and logs the provider-confirmed reset time. |
| Non-interactive request | Supported | `codex exec` with `--sandbox read-only`, `--disable shell_tool`, `--disable unified_exec`, `--disable apps`, `--disable browser_use`, `--disable computer_use`, `-c web_search="disabled"`, `--ignore-user-config`, `--ignore-rules`, `--ephemeral`, `--skip-git-repo-check`, `--json`, `-C <dir>`. |

### Interpretation rules (`interpretCodexRateLimits`)

| Provider data | aiws state |
| --- | --- |
| No `primary` window | unknown |
| `resetsAt` in the past | inactive (confirmed) |
| `usedPercent > 0`, `resetsAt` in the future | active (confirmed) |
| `usedPercent = 0`, no `resetsAt` | inactive (confirmed) |
| `usedPercent > 0`, no `resetsAt` | unknown |
| `usedPercent = 0`, `resetsAt` in the future | **unknown** (ambiguous — not guessed) |

## Real-request verification

### Codex CLI — verified 2026-11-21

One minimal request was sent with `aiws trigger --provider codex --yes`:

- The full trigger flag combination was accepted; `codex exec` exited 0 in 4.2 s.
- No tool-use events (`command_execution`, `file_change`, `mcp_tool_call`, `web_search`) were reported; the sandbox directory stayed empty.
- The post-trigger `account/rateLimits/read` succeeded. A window was already active at the time (12 % used), and the reset time did not change, as expected: a request inside an active window does not start a new one.

Still unverified: that a request sent with **no** active window starts a new 300-minute window ending at `trigger + 300 min`. aiws logs the provider-confirmed reset time after every trigger, so the first real scheduled run will show this.

### Claude Code — partially verified 2026-11-21

A minimal request was attempted with `aiws trigger --provider claude --yes`, in an environment where the Claude OAuth session had expired (`claude auth status` → `loggedIn: false`):

- The full trigger flag combination was accepted. The CLI did not reject any option, ran one turn and returned a JSON result.
- Observed result shape: `{ "type": "result", "subtype": "success", "is_error": true, "result": "Failed to authenticate: OAuth session expired and could not be refreshed", "num_turns": 1, "permission_denials": [] }`, exit code 1. Note that `subtype` is `success` even though `is_error` is true.
- No model response was produced, so no quota was used.

What this changed in aiws:
- When `is_error` is true, aiws now reports the redacted `result` text as the failure reason.
- `aiws trigger` now refuses to send when the CLI reports it is not logged in. Scheduled runs already skipped in that case.

Three more attempts were made on 2026-11-21 after logging in again, from two different shells. Each time `claude auth status --json` (also with an empty environment) returned `loggedIn: false, authMethod: none` for the `claude` binary on `PATH`. aiws correctly refused to send each time ("not logged in. No request was sent."). The cause appears to be the CLI login state on the test machine, not aiws.

**Status: unverified.** Still unconfirmed: a successful request with a valid CLI login, and whether that request starts a five-hour window. To verify, make sure `claude auth status --text` reports a login for the same `claude` binary aiws resolves from `PATH`, then run `aiws trigger --provider claude` once.
