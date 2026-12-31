# Fleet Web UI and commands

Human-facing fleet surfaces on dsh Web. They add zero model tool text, and `/fleet` never triggers a model turn.

## Tool cards (`tool.call.toolview`)

Client registers a card for every `EXTERNAL_AGENT_TOOL_NAMES` entry via `ctx.slots.inject('tool.call.toolview', ...)` + `ctx.slots.register({ name: 'tool.call.toolview', key: toolName, locale: NS, inject: ... }, Card)`:

- **Props** — read `props.phase`, `props.block` (partial `args` while preparing, `argsRaw`/`call.argsRaw`, result `content` text and `meta` from host `presentationMeta` carrying structured `details`), `props.sessionId`, `block.isError` and `props.useSession` cwd. Strings come from locale namespace `'external-agent'`.
- **Cards by tool** — start shows agent badge, mode/effort/model chips, prompt preview, running shimmer until `phase === 'result'`, taskId and refusal/error state; compare renders side-by-side slot cards from `details.results`; status/steer/follow_up/stop render compact summaries.
- **Buttons** — *Open Fleet* stores focus taskId in client store and calls `ctx.sidebarRight.openTab('external-agents')` (guarded try/catch). Live *Stop* posts document-relative `api/external-agent/action` with `{ sessionId, op: 'stop', taskId }` (no leading slash, so subpath mounts work).

## Right-sidebar Fleet tab

Two-step registration:
1. `ctx.sidebarRightTabs.register({ id: 'external-agents', kind: 'external-agents', title, multiple: true, keepMounted: true, guide: [...] })` inside `ctx.inject(['sidebarRightTabs'], ...)` + `ctx.effect`.
2. `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'external-agents', ... }, FleetPanel)` (plus optional `sidebar.right.pane.tab.title` with live count).

`FleetPanel` behavior:
- **Live data** — `EventSource('api/external-agent/events?sessionId=...')` consumes initial `{ type: "snapshot", snapshot }` and later `{ type: "update", snapshot }` frames (15s keepalive comments ignored). Initial/fallback fetch uses `'api/external-agent/state'`. Server pushes on hub fleet-change notifications and a 2s interval while subscribers exist so timers advance.
- **Scoping and badges** — server returns only tasks with `ownerId === sessionId`. UI shows active/idle/ended buckets (`totals`), agent, model, mode/effort, quiet timer and `stallKind`, `template` label, worktree/isolated path, context meter (`contextTokens`/`contextWindow`), token/cost totals (`in`, `out`, `cached`, `costUsd`), `verification` badge from `verifyResult`, `statusLine` and `error`/`stderrTail` on failure.
- **Inline actions** — buttons POST to `api/external-agent/action` (`fetch` JSON): `steer` and `followUp` with `{ taskId, text }` (disabled unless `steerable`/`followUpable`), `stop` (`taskId` or `all`), and `close` for idle sessions.
- **Answer paging** — `previewText` previews ~3,000 chars; full reading pages via `op: 'status'` + `{ taskId, offset }`, appending `page.text` and advancing `page.nextOffset` until `page.eof`.

## Session island activity

Client registers `conversation.session.panel.activity.icon` and, inside `ctx.inject(['sessionPanelActivities'], ...)`, an activity `id: 'external-agents'` whose `observe(sessionId)` returns an observable snapshot of active fleet items from `fleetStore`. Item `goto` action focuses/opens the Fleet tab; stop action posts `stop` through store. Optional services absent on a surface are skipped via guarded `ctx.inject`.

## `/fleet` client command

Inside `ctx.inject(['commandUi', 'sidebarRight'], ...)`, client registers `commandUi.register({ name: 'fleet', ..., ui: { kind: 'action', run } })` where `run` opens the right-sidebar Fleet tab locally — pure UI action, zero LLM turn. It also decorates `external-agents` to open the tab when commandUi is present; otherwise host command handles it. Locale dictionaries `en`/`zh` register via `ctx.locale.register`.

## Host slash commands (zero model turn)

Both use `ctx.commands.register` and return `{ kind: 'success', text }` or `{ kind: 'error', text }`, scoped to `ownerId = String(invocation.agent.id)` and cwd from `ctx.workingDirectory.get(invocation.agent.session)` (fallback session header cwd / `process.cwd()`):

- `/external-agents` — `list` (or empty), `status <taskId>`, `stop <taskId|all>`, `steer <taskId> <text>`, `follow-up <taskId> <text>`, `close <taskId>`. Calls `runHubTool` with caller ownerId/sessionDir (or `getOwnedTask` + `closeIdleSession` for close). Unknown subcommand or missing args returns `{ kind: 'error' }` with usage text.
- `/external-agent-stats` — `{ kind: 'success', text: formatMeterSnapshot(meter.snapshot()) }` reporting CLI-reported usage/cost counters (not billing).

## Snapshot DTO and auth boundary

`src/ui-types.ts` defines `FleetTaskDto`, `FleetTotalsDto`, `FleetSnapshotDto` (`revision`, `sessionId`, `serverTime`, `tasks`, `totals`) and `FleetActionRequest`/`Response`. Host mounts `/api/external-agent/{action,state,events}` through `ctx.connection.fetch.register`, inside dsh's authenticated `/api` owner-auth connection surface. Handlers validate `sessionId` and body shape and never return cross-session tasks. Details: [host-plugin.md](host-plugin.md).
