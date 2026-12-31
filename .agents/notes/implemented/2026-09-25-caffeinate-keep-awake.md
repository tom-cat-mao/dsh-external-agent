# A caffeinate assertion bound to the task pid holds off idle sleep

## Problem

A dispatched task can run for hours, and the dsh host process has no control over macOS power management: an idle Mac suspends the child process tree mid-turn. The external CLI child is what is at risk, and unattended long tasks are exactly when idle system sleep fires. A suspended child stops writing events, so the stall watchdog reports a quiet task that resumes only when the machine wakes. Telling users to run `caffeinate` manually alongside `dsh` is not a reliable contract.

## Decision

Every spawned task process gets a companion assertion from `src/keep-awake.ts` (`keepAwakeWhileRunning`): after spawn succeeds the hub spawns `caffeinate -i -w <childPid>` with `stdio: "ignore"` and unrefs it.

- `-i` is the idle **system** sleep assertion rather than `-d`, so the display can still turn off.
- `-w <pid>` binds assertion lifetime to the task process itself: task exit (settle, stop, reclaim, spawn failure or host death) releases the assertion through the kernel's pid watch with no counter to decrement and no kill path the hub can forget.
- Both spawn paths bind it: one-shot process creation in hub registry and `StdioProcess.spawnProcess` in `src/drivers/base.ts` (persistent drivers keep `task.proc === null` and are reached via `driver`, living across turns until 30-minute idle reclaim).
- Best-effort and darwin-only: off darwin, with missing pid, or when `caffeinate` spawn emits `error` (absorbed listener), it is a silent no-op so `ENOENT` can never crash the dsh host process.

It adds no tool parameter, config row or prompt text — prompt-surface cost is zero.

## Alternatives considered

1. **Duration-bound assertion (`caffeinate -i -t <seconds>`).** Strongest reason: needs no child pid and would cover non-child processes too. Why rejected: duration is a guess — too short still sleeps mid-task, too long holds the machine awake after task exit; `-w <pid>` replaces guessing with the child's actual lifetime.
2. **Hub state-machine bookkeeping starting/stopping one caffeinate per session.** Strongest reason: fewer companion processes per session. Why rejected: every missed exit path (settle race, spawn error, plugin dispose, host SIGKILL) risks a permanent sleep assertion with no process left to release it; kernel pid-watching cannot be forgotten.
3. **Wrap task argv as `caffeinate -i <cli> <args>`.** Strongest reason: single process, assertion and work die together. Why rejected: rewrites dispatched argv, so receipts and process checks would report `caffeinate` as executable and inherit its signal semantics across all seven adapters and drivers.
4. **Opt-out config flag or env var.** Strongest reason: user who wants Mac to sleep during a task can disable it. Why rejected: adds config/test surface for behavior that only prevents idle sleep on macOS while leaving display sleep intact; failure mode does not justify another knob.

## Consequences

Benefit: long external tasks on macOS are not suspended by idle system sleep, and cleanup is delegated to kernel pid-exit semantics in every failure mode.

Cost: one short-lived helper process per task process on macOS; CI on Linux covers only the no-op branch, so darwin binding is exercised by local tests on macOS.
