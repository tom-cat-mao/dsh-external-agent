# Architecture

Layers, dispatch flow and runtime contracts of `dsh-external-agent` on dsh.

## Layers

- **Entry (`src/index.ts`)** — named exports only (`name`, `inject`, `Config`, `apply`). `apply` returns immediately for `DSH_EXTERNAL_AGENT_CHILD === "1"` (or `DSH_CHILD_DISABLE_EXTERNAL_AGENT`), then wires tools, lazy controller, prompt guidance, skill, commands, notification bridges, fleet service, HTTP/SSE and one `ctx.effect` teardown.
- **Platform (`src/platform/`)** — `tool-runner.ts` (`defineTool` bridge, `runHubTool`), `lazy-tools.ts` (per-owner `AgentToolRegistry`), `host-bridge.ts` (`Agent` notices and `nextTurn`), `fleet-service.ts` (DTO snapshots and actions), `http-rpc.ts` (`/api/external-agent/*`), `skills.ts`, `prompt-guidance.ts`, `commands.ts`.
- **Hub (`src/hub/`)** — `tools.ts` (`HubToolSpec` seven), `registry.ts` (owner-scoped task registry, settle finalize, watchdog, worktrees), `reporting.ts` and `shared.ts` (receipts, predicates, constants).
- **Targets** — `src/adapters.ts` (`ADAPTERS` argv/policy), `src/drivers/` persistent drivers (`pi-rpc`, `codex-app-server`, `acp` for kimi/codebuddy/dsh, `stream-json` for claude/qoder) selected by `SESSION_DRIVERS`; `src/dsh-launch.ts` child dsh overlay. Assets `src/artifacts.ts`, `src/templates.ts`, `src/fleet.ts`, `src/meter.ts` support archive, templates, snapshots and usage.

## Dispatch flow

1. **Context** — `resolveContext` maps tool exec to `ownerId = String(exec.agent.id)` (fallback `"unowned"`), session cwd (`ctx.workingDirectory.get(agent.session)` → header cwd → `process.cwd()`), and `sessionDir = <DSH_HOME>/external-agent/<encodeURIComponent(ownerId)>`.
2. **Validate** — hub checks mode/effort ranges, pi extension flags, concurrent write/yolo conflict per cwd, templates and relay args. Refusals return before spawn and never activate lazy tools.
3. **Spawn** — `isolate: true` creates a fresh git worktree first. Hub starts the target's persistent session driver (`startPersistentTask`), recording state, transport, model/effort requests, argv and watchdog config under a taskId.
4. **Events** — drivers parse protocol frames into `AgentEvent`s feeding status, answer buffers, meter and stall clocks (`lastEventAt`, `lastMeaningfulEventAt`). Fleet SSE broadcasts fire on hub change hooks plus a 2s interval while subscribers exist.
5. **Watchdog** — 30s scanner flags quiet or struggling tasks past effective threshold (default 15m, adaptive down to 3m floor), capped at 3 notices per streak. `external_agent_wait` claims stall early-returns on watched tasks.
6. **Settle** — on turn end or exit the task settles. Fail-open finalize archives long answers, runs `verify` through `finalizeHooks.exec`, collects worktree diff-stat and appends board rows. Settle notices fire after finalize unless a waiter claimed them, and SSE pushes fresh snapshots.

## Owner scoping and notification flow

A dsh host serves many sessions at once. Every task stores `ownerId`: status without `taskId` lists only the caller's tasks; status/stop/wait/steer/follow-up/close refuse foreign `taskId`s without leaking details. `registerOwnerBridge(ownerId, bridge)` binds push delivery per owner. When no live `Agent` is mounted, `sendMessage` throws synchronously so hub keeps the notice in `pendingNotificationIds` and retries via `retryPendingNotifications` on `agent/created` or mount.

Notice text is wrapped in `<system-reminder><external-agent-notification ...>` with embedded closers neutralized and an automated-source disclaimer, sent via `createUserMessage` (`source.kind = 'external-agent'`). `steer` calls `Agent.steer`, `followUp` calls `Agent.followup`, and `nextTurn` buffers per owner until `agent/pre-step` sees a human `user` message. Details: [host-plugin.md](host-plugin.md).

## Tool map

- `external_agent_start` — validate, dispatch background task, return taskId/receipt.
- `external_agent_status` — progress/steerability, paged recall via `taskId`+`offset`, or owner fleet summary.
- `external_agent_wait` — block in-turn (`mode` `all`/`any`) until settle, timeout or watched stall.
- `external_agent_compare` — fan one brief to 2–8 specs, report answers side by side.
- `external_agent_stop` — protocol cancel then SIGTERM/SIGKILL (`all` scoped to owner).
- `external_agent_steer` — step-boundary guidance on a running steerable owned task.
- `external_agent_follow_up` — continue a settled alive session, or deliver `fromTaskId` relay.

## Receipts and tool definitions

Receipts report exact argv (filled from `driver.argv` once persistent start resolves), effective policy, model/effort forwarding, transport, watchdog and notify settings — what the target CLI was actually asked to do. Unsupported overrides are noted, never silently claimed. The seven dsh tools set `host: "independent"`, omit `timeoutMs` (hub owns deadlines) and render `{ text, details }` with `details` mirrored into `presentationMeta` for Web cards.

## See also

- [adapters.md](adapters.md) — per-CLI capability matrix.
- [capabilities.md](capabilities.md) — archive, verify, templates, relay and worktrees.
- [prompt-surface.md](prompt-surface.md) — prompt layers and lazy budgets.
