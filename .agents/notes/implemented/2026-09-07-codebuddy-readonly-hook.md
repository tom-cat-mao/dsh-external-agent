# codebuddy readonly: settings rules + Bash hook

## Problem

codebuddy's readonly tier must refuse edits and writes while keeping the ACP turn alive. Plan mode does not fit codebuddy's ACP behavior the way plain permission-mode spelling suggests: once permission requests are auto-rejected by a fail-closed driver, turns can cancel instead of refusing just the individual tool call.

## Decision

Run codebuddy ACP readonly under `--permission-mode dontAsk` with a runtime-built inline `--settings` payload (`buildReadonlySettings` in `src/adapters.ts`); one-shot readonly uses `default` mode with the same settings:

- `permissions.allow`: `Read`, `Grep`, `Glob`, `NotebookRead`, `WebSearch`, `WebFetch`.
- `permissions.deny`: `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `NotebookWrite`, `PowerShell`, `Agent`, `Task`, `DelegateTool`. Rule-layer denies are silent, so the turn continues instead of dying on a permission round-trip. `Bash` stays out of `permissions.deny` so the hook runs.
- `hooks.PreToolUse` matcher `Bash` running `node hooks/codebuddy-readonly.js`, which heuristically allows common read-only commands and denies edits, redirects and mutating commands.

The hook path resolves from `import.meta.url` (`../hooks/codebuddy-readonly.js`, identical from `src/` and `lib/`) and is shell-quoted. As a fail-safe the ACP driver also sets fail-closed `reject` handling for residual `session/request_permission` in readonly.

## Alternatives considered

1. **Plan mode.** Strongest reason: the CLI's own read-only mode, so no custom rule payload needed. Why rejected: permission asks cancelled by a fail-closed driver can cancel the whole turn rather than one tool call.
2. **Prompt-only read-only instruction.** Strongest reason: zero flags, settings or hook files. Why rejected: violates mechanical tier enforcement and lets a misbehaving tool call edit files before anything notices.
3. **OS sandbox wrapper.** Strongest reason: airtight boundary independent of heuristic parsing. Why rejected: codebuddy offers no sandbox flag of its own here, and wrapping argv would change receipts and cross-platform support.

## Consequences

Benefit: readonly runs neither prompt nor cancel the turn on denied edits, and deny-rule refusals keep turns productive.

Cost: the Bash hook is a heuristic filter, not a sandbox — allowed script runners (`node`, `npm`, etc.) can exceed simple patterns, and settings deny lists need upkeep. Docs, matrix and SKILL explicitly label codebuddy readonly best-effort.
