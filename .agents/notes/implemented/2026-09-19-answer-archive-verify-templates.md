# Answer archive, verify, templates and meter

## Problem

External-agent answers inlined whole into the coordinator transcript are replayed on every later model request (an 8-way compare easily costs tens of thousands of tokens per turn). Answers had no durable store, verification cost coordinator turns, and CLI-reported usage/cost was parsed then discarded. In dsh the host is not pi: execution and session storage must come from hub plumbing and per-owner session dirs rather than `pi.exec` or pi session directories.

## Decision

1. **Archive at settle (`src/artifacts.ts`)** — answers over 4,000 chars or matching `## Summary` + `## Details` store content-addressed files `<sessionDir>/answers/<taskId>-turn<N>.md`. Inline becomes handle + Summary (or head/tail excerpt). Recall reuses `external_agent_status({ taskId, offset })` (≤15,872 bytes, ≤398 lines). Write errors fail open inline with `archiveError`.
2. **`verify` param (start/compare)** — caller command wins; `verify-report` suggested command is fallback and skipped for readonly tasks. Hub runs it via `finalizeHooks.exec` (bound by dsh host `apply` to `createVerifyExec` using Node child process with timeout kill) in task cwd; results record exit code, duration and ≤1,500-char `outputTail`. No verdict, no rollback.
3. **Templates (`src/templates.ts`)** — five builtins, lookup `.dsh/external-agent/templates` in project then user home, one `{{TASK}}` placeholder, receipt label `name@version`. Unknown names refuse.
4. **Meter (`src/meter.ts`)** — fold parsed usage/cost samples into per-task and lifetime totals, exposed by `/external-agent-stats` (and never as a billing figure).
5. **Thin prompt cost** — no extra tools for archive, verify or templates; details live in `external-agent` skill and parameter descriptions.

## Alternatives considered

1. **Host message projection to rewrite older tool results.** Strongest reason: can compress outputs from any tool, not just ours. Why rejected: rewriting transcript history invalidates prompt caches from that point and dsh session log format discourages mutating past messages; pack-at-write needs no projection.
2. **Worker-written report files as the only persistence.** Strongest reason: files double as evidence artifacts for later workers. Why rejected: readonly workers cannot write (as a universal persistence layer); hub archiving covers every mode.
3. **Separate `external_agent_recall` or `obs_recall` tool.** Strongest reason: clean schema separation from status. Why rejected: an eighth tool adds permanent description cost; `offset` on status achieves the same paging.

## Consequences

Benefit: long answers stop replaying in full, archive recall needs no new tool, and verify/templates fit the seven-tool surface.

Cost: reading full archived answers costs extra paged `status` calls; `sessionDir` is per-owner (`<DSH_HOME>/external-agent/<ownerId>`) so sessions never share archive paths accidentally.
