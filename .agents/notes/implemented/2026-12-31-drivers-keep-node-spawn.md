# Drivers and git/verify plumbing keep Node child_process spawn

## Problem

dsh offers host services like `ctx.subprocess` (managed subprocess spawning with environment scrubbing and lifecycle ownership) and plugin `ctx` execution helpers. It is tempting to route all external CLI drivers, `git worktree` commands and `verify` commands through host subprocess services. But persistent drivers in this port are exact protocol clients speaking NDJSON/JSON-RPC over child stdin/stdout with strict framing, line splitting (including U+2028/U+2029 handling), SIGTERM→SIGKILL escalation and verbatim argv receipts.

## Decision

Keep `node:child_process` (`spawn` / `execFile`) for external CLI drivers and hub-internal plumbing, with disciplined cleanup owned by plugin teardown:

- **Drivers (`src/drivers/base.ts` and protocol drivers)** — spawn directly with `spawn(executable, argv, { cwd, env: mergeSpawnEnv(process.env, extraEnv), stdio: ['pipe', 'pipe', 'pipe'] })`, preserving exact argv for receipts, custom env overlays per dialect (e.g. `KIMI_CODE_NO_AUTO_UPDATE=1`, `DSH_PERMISSION_MODE` and `DSH_EXTERNAL_AGENT_CHILD=1` on `dsh` children, `DSH_HOME` stripped) and direct stream `data`/`error`/`close` handlers. Protocol errors and malformed stdout lines never crash the host process.
- **Git worktrees and verify** — `git rev-parse` / `git worktree add` run through direct `execFile` (no shell injection, exact argument boundaries); `verify` runs through `createVerifyExec` (`execFile`/shell string per contract with timeout kill and `{ stdout, stderr, code }` result including non-zero exit codes) assigned to `finalizeHooks.exec`.
- **Host process exit and plugin dispose guards** — plugin `apply` registers a `process.on('exit', onExit)` fallback that synchronously kills alive `task.driver` / `task.proc` processes (removed from `process` listeners on dispose via `process.off`), and `ctx.effect` teardown calls `shutdownHub()` which stops running tasks and kills/reclaims alive persistent drivers and clears idle-reap and watchdog timers. Driver `kill()` terminates stdin and escalates SIGTERM → SIGKILL on lingering children, so no grandchild holds stdio pipes open.

## Alternatives considered

1. **Route every driver spawn through `ctx.subprocess`.** Strongest reason: host-owned process registry and automatic env scrubbing. Why rejected: dsh's `ctx.subprocess` env scrubbing policy can strip or alter ambient variables targets legitimately inherit (`HOME`, `PATH`, auth/proxy vars), and managed process wrappers complicate verbatim stdio backpressure, signal semantics and exact `argv` receipts that tests and protocols depend on.
2. **Rely solely on host process exit to reap child CLIs (no dispose hooks).** Strongest reason: minimal teardown code. Why rejected: dsh HMR/plugin reload disposes plugin fibers without exiting the host process — orphaned `kimi acp`/`pi --mode rpc`/`dsh` children would keep running and writing files after plugin unload.

## Consequences

Benefit: protocol framing, timeout kills and argv receipts match upstream `pi-external-agent` behavior verbatim, all offline fake-binary driver tests run unchanged without mocking `ctx.subprocess`, and child processes never outlive plugin dispose or host exit.

Cost: plugin code must be explicit about environment inheritance (scrubbing nothing critical while adding per-child vars in an `env` object rather than mutating `process.env`) and must keep dispose paths exhaustive (`shutdownHub` + driver `kill` + timer clears + listener removal).
