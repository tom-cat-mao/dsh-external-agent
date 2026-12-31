# Exclusive tool barriers and parent-owned hub invariants

## Problem

Three dsh-specific runtime hazards survived unit-level parity checks:

1. `isConcurrencySafe: () => true` on six tools told dsh's scheduler they mutate only tool-private state and never touch shared state. They call `runHubTool`, which mutates parent-owned hub registries and reads `running` write conflicts before `await` template/worktree loads and `startTask`. Two parallel `start` calls could both pass `validateDispatch` and spawn conflicting writers in one directory, violating dsh's `isConcurrencySafe` contract.
2. `index.ts` replaced `finalizeHooks.exec` with a second `createVerifyExec` runner lacking the 1s post-SIGKILL fallback resolution; a detached grandchild holding stdout/stderr pipes kept `close` (and `finalizePromise`) pending forever. Active verify groups also survived `process.on("exit")`.
3. Header-restored lazy tools were active in `activeNames` and `AgentToolRegistry` but hub `lazyByOwner` still had `activated: false`, so the next `loader/volatile-update` `reconcile()` parked them again and the next real dispatch emitted a false activation notice. Follow-ups also raced a previous settle notice and `stopTask`'s 2s cancel-escalation kill.

## Decision

- Omit `isConcurrencySafe` on all seven `external_agent_*` tools so dsh's `tool-calls` scheduler runs them as exclusive barriers; `execute` throws on `runHubTool` `isError` so dsh marks internal failures as tool errors.
- Keep one verify implementation (`verifyExec` in `verify-exec.ts`) used by default in `registry.ts`, `index.ts` and `createVerifyExec`; track active verify runs in a module map and `killActiveVerifyProcesses()` (group SIGKILL, pipe destroy, immediate code-137 settle) on `shutdownHub()` and process `exit` (with group SIGKILL on child/driver pids). Unref driver JSON-RPC timeout timers.
- `seedAgent` calls `markOwnerLazyActivated(ownerId)` after applying header-restored lazy names. `beginFollowUpTurn` clears queued stale `pendingNotificationIds` and `stopReclaimTimer`; settle push/retry skip running tasks; `stopTask` tracks its escalation timer on the task and only reclaims when still `stopped`.

## Alternatives considered

1. Keep `isConcurrencySafe` on `start`/`status` and lock inside the hub around `validateDispatch`..`startTask`.
   - Strongest reason: would let read-only `status` overlap mutating calls and keep parallel dispatch throughput.
   - Why rejected: hub is parent-owned mutable state, which `isConcurrencySafe` forbids by dsh's contract regardless of internal locks; `start` returns immediately without waiting for the child, so sequential dispatch costs milliseconds while background tasks still run concurrently.
2. Only unref verify timers without killing process groups on exit.
   - Strongest reason: smallest diff in `verify-exec.ts`.
   - Why rejected: unref timers do not reap detached child groups holding pipes, and an exiting host must not leave orphaned `verify` scripts mutating user repositories.

## Consequences

- Parallel tool calls in one model batch no longer race dispatch checks or mutate hub maps concurrently; multi-target fan-out still uses one `external_agent_compare` call.
- Detached pipe-holding grandchildren cannot hang `wait`/`compare` or plugin teardown past ~1s; shutdown settles active verify promises immediately.
- Cross-owner write refusals keep refusing conflicting cwds (filesystem safety) but advise `isolate: true` instead of `external_agent_stop` on another owner's task; retained-worktree inventory lines filter to the requesting owner.
