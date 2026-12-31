# Owner-scoped tasks, bridges and session directories

## Problem

`pi-external-agent` ran inside a pi process that served exactly one session, so the hub's global task `Map` could treat every task as belonging to the caller. A dsh process hosts many concurrent Sessions/Agents: one shared task registry without ownership filtering would let session A see, steer, stop, wait on or close session B's external agents, and push notifications could land in the wrong agent's context.

## Decision

- **Owner identity on every task**: dispatched `Task` records `ownerId` (from `ToolRunContext.ownerId`, supplied by dsh `resolveContext` as `String(exec.agent.id)` with fallback constant `"unowned"`). `taskSnapshot` includes `ownerId` and `Task` also records per-task `archiveDir = ctx.sessionDir`.
- **Owner-scoped model tools**: all seven hub entry points filter by `ctx.ownerId` (passed into `runHubTool` from `RunToolContext`): `status` without `taskId` lists only `task.ownerId === ownerId`; lookups by `taskId` (status, stop, wait, steer, follow_up, close, relay target/source) refuse foreign or unknown ids identically with known taskIds for that owner only — never leaking another session's brief or state. `stop({ all: true })` stops only caller's tasks. Compare specs/slots and boards inherit caller `ownerId` and default board path under caller `sessionDir`.
- **Per-owner storage paths**: `sessionDirForOwner(ownerId)` computes `<DSH_HOME>/external-agent/<encodeURIComponent(ownerId)>` per call (reading `process.env.DSH_HOME` dynamically, never cached once at import). `sessionDir` flows into `RunToolContext` and hub `archiveDir`/board defaults, so archives and board files for different sessions cannot collide.
- **Per-owner notification bridges**: `registerOwnerBridge(ownerId, bridge)` stores bridges in a map; `notifySettled` and `notifyWatchdog` route to `bridges.get(task.ownerId ?? UNOWNED_OWNER)`. Missing bridge or synchronous throw queues `pendingNotificationIds` for `retryPendingNotifications(ownerId)` when that owner Agent mounts (`agent/created` or plugin mount loop over `ctx.agents.list()`).
- **Lifecycle cleanup**: plugin dispose calls `shutdownHub()` stopping running tasks, killing alive drivers, clearing idle-reap and watchdog timers, clearing bridge map and task map. Slash commands `/external-agents` and fleet HTTP/SSE actions also derive owner from `invocation.agent.id` or validated `sessionId` and never cross owners.

## Alternatives considered

1. **Separate hub instance per session via Cordis scope.** Strongest reason: physical isolation of registries, bridges and timers per owner. Why rejected: `registry.ts`/`tools.ts` are module-level singletons shared with pure reporting helpers and Web fleet snapshot code; rewriting the whole hub to instance DI would touch every module and complicate global dispose.
2. **Namespace task IDs by session but skip ownership checks.** Strongest reason: minimal diff and hard-to-guess ids. Why rejected: security by obscurity — a listed taskId from shared logs or worktrees could still be stopped or read cross-session.
3. **Tag ownership only in fleet UI and leave model tools global.** Strongest reason: smaller code change. Why rejected: model tools are the primary attack/accident surface — cross-session steering or stopping is exactly what must not happen.

## Consequences

Benefit: many sessions share one plugin instance safely; each session sees only its own fleet in `status`, Fleet tab, `/external-agents` and SSE, and notifications reach only their owning Agent.

Cost: legacy/unowned tasks (`ownerId` undefined) are visible only to fallback owner `"unowned"`; hub tests and host callers must thread `ownerId` consistently through every `runHubTool` call.
