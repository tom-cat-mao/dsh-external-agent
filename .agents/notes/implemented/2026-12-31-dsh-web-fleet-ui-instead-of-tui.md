# dsh Web Fleet UI (tool cards + right sidebar + SSE) instead of pi TUI

## Problem

`pi-external-agent` showed fleet status in a pi TUI widget above the editor, a footer line and an `/external_agent_fleet` interactive overlay (`ctx.ui` components). dsh's web client has no pi TUI component tree: UI extensions render through declarative React slot registrations and sidebar tab types, while headless/ACP sessions have no browser UI at all. Humans still need rich live fleet visibility and one-click actions without spending model turns.

## Decision

Build fleet UI in `src/client/` on three dsh-native surfaces backed by host HTTP/SSE:

1. **Seven tool call cards** in `tool.call.toolview` (keyed by each `external_agent_*` name) reading `block` args/content/`meta` (`presentationMeta`) and `phase`, with Open Fleet and live Stop buttons (`POST api/external-agent/action`).
2. **Right-sidebar Fleet tab** kind/id `external-agents`: registered via `ctx.sidebarRightTabs.register` (inside `ctx.inject(['sidebarRightTabs'])` + `ctx.effect`) and `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'external-agents' })`, with optional title slot and `sidebar.right.pane.tab.title` active count. Opened by card buttons, `/external-agents` decoration and pure client `/fleet` (`commandUi.register` with `ui: { kind: 'action' }`, no model turn).
3. **Live updates and actions over `ctx.connection.fetch` routes** (`/api/external-agent/action`, `state`, `events`): SSE `EventSource('api/external-agent/events?sessionId=...')` for snapshot/update frames and JSON `fetch` for actions and `status` paging. Routes ride dsh's authenticated `/api` connection surface rather than opening a raw `webServer` port or running Typert RPC codegen. Snapshots map hub `Task` objects to pure JSON `FleetTaskDto` in `src/ui-types.ts`, filtered to `ownerId === sessionId`.
4. **Optional session island** — `conversation.session.panel.activity.icon` slot and guarded `ctx.inject(['sessionPanelActivities'])` activity registration mirror active fleet items when that service exists.
5. **Styling and locale** — one injected `<style>` element using `var(--dsw-alias-*, fallback)` design tokens (removed on dispose) and `ctx.locale.register('external-agent', { en, zh })`.

## Alternatives considered

1. **Port pi TUI widget/overlay directly.** Strongest reason: keeps upstream layout and keyboard model. Why rejected: dsh Web has no pi `ctx.ui` TUI renderer; the APIs do not exist in browser or ACP hosts.
2. **Expose a custom raw `webServer` port or Typert RPC channel for fleet state.** Strongest reason: dedicated server/API namespace independent of connection routes. Why rejected: bypasses dsh's built-in `/api` owner-auth and origin handling or pulls heavy codegen/client coupling; `ctx.connection.fetch` gives auth, routing and SSE cleanly.
3. **Store fleet state in session log custom events (`session.append`).** Strongest reason: durable replay from session history for free. Why rejected: dsh session format validation rejects unknown non-ignorable event types on reload; tool results plus HTTP/SSE snapshots carry all needed UI state.

## Consequences

Benefit: rich interactive fleet management for Web users with zero model-turn cost, full reuse of dsh `/api` auth, clean behavior on headless/ACP hosts (client bundle never mounts there, host HTTP commands still work), and HMR-safe disposal of tabs, slots and styles.

Cost: client and host must agree on `FleetSnapshotDto`/`FleetActionRequest` DTOs and document-relative `'api/external-agent/...'` URLs; SSE connections require snapshot caching per session and 2s tick interval while clients are subscribed.
