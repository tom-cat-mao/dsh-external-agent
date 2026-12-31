# Capabilities

Opt-in mechanics around a dispatch. Per-owner files live under `sessionDir = <DSH_HOME>/external-agent/<encodeURIComponent(ownerId)>`.

## Answer archive and recall

On `done` settle, answers over 4000 chars or with `## Summary`+`## Details` are stored under `<sessionDir>/answers/<taskId>-turn<N>.md` (sha256 recorded); persistent sessions archive per turn. Inline text becomes handle + worker Summary (or head/tail excerpt) plus a recall line naming `external_agent_status({taskId, offset})`. Recall uses byte `offset` (UTF-8-safe), ≤15,872 bytes and ≤398 lines per page, with `next_offset`/`eof` header — no separate recall/`obs_recall` tool. Write errors are fail-open: answer stays inline with `archiveError`.

## verify

`verify: { command, timeoutSeconds? }` (start/compare) runs after `done` settle in task cwd via `finalizeHooks.exec` (`createVerifyExec`). Timeout defaults 120s (uncapped by hub; timeout kills child). Result carries `exitCode`, `durationMs` and ≤1,500-char `outputTail` — mechanical check, no verdict or rollback. Fallback is `verify-report`'s suggested command, skipped for readonly or missing exec hook. `wait`/`compare` await `task.finalizePromise` before reporting.

## Templates

`template: "<name>"` wraps task text. First hit wins:
1. `<project>/.dsh/external-agent/templates/<name>.md` (project)
2. `~/.dsh/external-agent/templates/<name>.md` (user; `<homeDir>/.dsh/external-agent/templates`)
3. shipped `templates/<name>.md` (builtin)

Frontmatter: `name`, positive integer `version` (default 1), `description`. Body has one `{{TASK}}` (`applyTemplate` throws on missing/repeated placeholder); footer after it is the final contract. Receipt label `name@version`; unknown names refuse with searched paths; non-basenames reject. Builtins: `evidence-research`, `verify-report`, `review-report`, `relay-envelope`, `board-entry` (row reference; compare builds rows inline).

## Isolate worktrees

`isolate: true` (start/compare slots) uses Node `execFile` (`git rev-parse`, `git worktree add`) to create `<git-toplevel>/.external-agent/worktrees/<taskId>` on branch `ea-<taskId>` and dispatches there. Non-git cwd refuses. Task ids allocate before creation; failed `worktree add` cleans only paths this call created. Hub never auto-merges or auto-deletes retained worktrees. Status and settle notices carry path, branch and `diff --stat HEAD` plus porcelain count, plus a `retained worktrees:` line (oldest 3 + `+N more` past five).

## Compare board

`board` on compare takes an explicit JSONL path (resolved against call cwd), defaults to `<sessionDir>/board.jsonl` when sessionDir exists, and `""` disables. Every slot settling `done` with an answer appends one row at finalize (post-timeout settles included): `{ ts, taskId, agent, mode, claim, anchors, answerRef, answerSha256, status: "unverified", supersedes }`. Report ends with a `board:` digest; write failure reports `board: unavailable` without failing compare.

## Relay

`external_agent_follow_up` with `fromTaskId` wraps an answer window in `relay-envelope` (loaded against target cwd) with up to 12 extracted `path:line` anchors. `message` is ignored (receipt notes it); never spawns a task.

- Source `done`/`failed` with non-empty excerpt (`running`/`stopped`/self refuse). `offset` default 0, `length` default 4000 (clamped 1–16000 bytes; UTF-8/page limits). `purpose`: `combine` (default) | `reproduce` | `challenge`.
- Target: owned persistent session — running → `steer` (refused if unsteerable), non-running alive → `followUp` (reclaimed refuses).
- Hops: refuse at `source.relayDepth >= 2`; target hop = `max(target.relayDepth, source.relayDepth + 1)`. Receipt: bytes, 8-hex sha256, `via`, hop, 500-char excerpt; status shows `relays received: N`.

## Meter and evidence rule

Meter sums CLI-reported `usage`/`costUsd` samples per task/lifetime without pricing: `pi` tokens+cost, `claude` tokens+non-zero cost deltas, `qoder` non-zero tokens only; `codex`/ACP report context tokens/window without meter cost samples. `/external-agent-stats` prints `formatMeterSnapshot` (not billing). Hub captures diff-stat, exit codes and anchors mechanically but never verifies claims.

## Wait and watchdog

`external_agent_wait` (`timeout` default 600s clamped 5–3600s; `mode` `all` default / `any`) exits on settle, timeout or when every running watched task is stalled. Stalls (shared with 30s scanner): quiet (`watchdog` default 15m, or with ≥5 of last 16 meaningful gaps `min(max(8 × median, 3m), watchdog)`) or struggling (5m noise events without message/reasoning/tool progress). Notices cap at 3 per streak; `watchdog: 0` disables; `notify: "off"` blocks pushes only. See [prompt-surface.md](prompt-surface.md).
