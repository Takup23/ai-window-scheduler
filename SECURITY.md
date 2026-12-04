# Security Policy

## Supported versions

Only the latest released version of `ai-window-scheduler` receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.
Use GitHub's private vulnerability reporting ("Security" tab → "Report a vulnerability") on the project repository.
We aim to acknowledge reports within 7 days.

## Security design

- **No credentials are handled.** aiws never reads, stores, prints or modifies provider tokens or authentication files. It relies entirely on the official `claude` and `codex` CLIs and their existing logins.
- **No private endpoints.** Usage data is only read through officially shipped CLI functionality (`codex app-server` JSON-RPC). No HTTP calls are made by aiws itself.
- **Safe subprocesses.** All commands are spawned with an argument array and `shell: false`, with timeouts and output limits.
- **Minimal requests are sandboxed.** Requests run in an empty directory outside any repository with tools disabled (see README → Security considerations). Permission-bypass flags such as `--dangerously-skip-permissions` or `--dangerously-bypass-approvals-and-sandbox` are never used.
- **Redaction.** Log messages and structured data pass through a redactor (bearer tokens, API keys, JWTs, emails, secret-like keys). Model responses are never logged.
- **File permissions.** Config, state and log files are created with mode `0600` inside `0700` directories. The LaunchAgent plist is `0644` (required by launchd) and contains no secrets.
- **No privilege escalation.** The scheduler is a user-level LaunchAgent; `sudo` is never required.
