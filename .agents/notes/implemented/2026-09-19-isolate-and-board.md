# Isolate (git worktree) + board (compare evidence)

## Problem

Parallel write tasks in one directory are refused by the hub's write-conflict guard, blocking grouped implementation work. Compare results otherwise live only in transcript and tool results, with nothing durable for later workers or coordinators to audit.

## Decision

**Isolate.** `isolate: true` on start/compare runs `git rev-parse` and `git worktree add <git-toplevel>/.external-agent/worktrees/<taskId> -b ea-<taskId>` via Node `execFile`, then dispatches with the worktree as cwd. Task ids allocate before creation so refused dispatches leave no worktrees. Hub never merges and never deletes retained worktrees; failure cleanup runs `worktree remove --force` only when the path did not exist before this call. Finalize collects `diff --stat HEAD` and porcelain count. Status and settle notices carry path, branch and a `retained worktrees:` inventory (3 oldest + `+N more` past five).

**Board.** Compare `board?: string` takes an explicit JSONL path, defaults to `<sessionDir>/board.jsonl` (per-owner session dir), and disables on `""`. Each slot settling `done` with an answer appends one JSONL row at finalize time — including after a batch timeout — with `{ ts, taskId, agent, mode, claim, anchors, answerRef, answerSha256, status: "unverified", supersedes }`, aligned with `templates/board-entry.md`. Report adds a digest line and write errors degrade to `board: unavailable` rather than failing compare.

## Alternatives considered

1. **Auto-merge or auto-clean worktrees on settle.** Strongest reason: prevents worktree directories piling up. Why rejected: merge/cleanup are semantic judgments (the diff may be wrong or unwanted); retained inventory keeps accumulation visible without destroying work.
2. **Host exec hook for git plumbing.** Strongest reason: single execution path for all commands. Why rejected: hub git plumbing must also work where host exec is stubbed or unbound; direct `execFile` of `git` is testable with real git and keeps receipts separate from verify commands.
3. **Write board rows at report time.** Strongest reason: single write site at batch end. Why rejected: slots settling after the batch timeout would never be recorded; finalize-time append captures them all.

## Consequences

Benefit: parallel writers work in isolated directories without weakening the same-cwd guard, and compare evidence survives transcript compaction.

Cost: worktree directories accumulate until the human owner removes them, and board rows are claims marked `unverified` by construction until a verifier checks them.
