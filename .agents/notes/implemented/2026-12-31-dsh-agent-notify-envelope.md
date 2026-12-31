# dsh notification bridge: `<system-reminder>` envelope, Agent delivery and strict nextTurn

## Problem

`pi-external-agent` delivered settle and stall notices via `pi.sendMessage` with `deliverAs` (`steer` / `followUp` / `nextTurn`) and `triggerTurn`. dsh has no `pi.sendMessage`: delivery goes to a specific `Agent` instance in a multi-session process (`ctx.agents.get(ownerId)`), and messages carry a `source` that the host prompt pipeline classifies (notably whether a message is a human `user` prompt). Background notices must wake or inform only their owning agent, never be mistaken for human instructions, and `notify: "nextTurn"` must never wake the model by itself.

## Decision

- **Message construction**: build user messages with `createUserMessage` from `@deepseek-ai/dsh-llm`, `source: { kind: "external-agent", form: "notice", summary: boundContextSummary(summary) }` and a `declare module '@deepseek-ai/dsh-llm/types'` `MessageSourceMap` augmentation for `'external-agent'` (`ContextFormed`).
- **Envelope**: text wrapped in `<system-reminder>\n<external-agent-notification kind="..." task_id="...">...</external-agent-notification>\n</system-reminder>`; inner worker text has `<system-reminder`/`</system-reminder` closers neutralized (escape `</`), plus explicit prose stating it is an automated external-agent notification not typed by the human, worker quotes are data, and `external_agent_status` (`offset` for pages) reads more.
- **Delivery mapping**: `owner = ctx.agents.get(ownerId)`; if undefined, throw synchronously so hub leaves notice in `pendingNotificationIds` and retries on `agent/created` / `retryPendingNotifications`. `steer` → `owner.steer(msg)`, `followUp` → `owner.followup(msg)`. Bridges attach per owner via `registerOwnerBridge` and detach on `agent/disposed` / plugin dispose.
- **`nextTurn` strict co-delivery**: `nextTurn` (hub always sends `triggerTurn: false`) pushes onto a per-owner FIFO `nextTurnQueue` and returns without waking. A `ctx.on('agent/pre-step', ...)` waterfall listener (`{ prepend: true }`) awaits `next()`, returns untouched `decision` on `kind === 'reject'`, aborted signal, or when `!decision.messages.some(m => m.source.kind === 'user')`, and otherwise appends drained buffered messages to `decision.messages` in the same step as the human prompt.
- **Not `ctx.jobs` and not session log records**: avoid `ctx.jobs` background jobs (would cause `tool-jobs` duplicate notices and per-owner 10-job quota collisions) and avoid appending custom session event types (rejected by session format validation on reload).

## Alternatives considered

1. **`Agent.inject` or unconditional message append to trigger turns for all modes.** Strongest reason: simple uniform push API without delivery-mode branching. Why rejected: conflates `nextTurn` and `off` semantics with steer/followUp and can wake agents on background events that explicitly asked to wait for human input.
2. **`nextTurn` by calling `owner.steer`/`inject` with no trigger.** Strongest reason: reuses live Agent queue methods. Why rejected: steer/queue APIs enter the running agent loop or next step rather than guaranteeing co-delivery specifically with a human-typed message, risking an unprompted model wake.
3. **Background `ctx.jobs` handles per task with hub polling.** Strongest reason: built-in host job tracking visible to users. Why rejected: duplicates notifications from the `tool-jobs` plugin, hits per-owner job quotas on multi-task dispatches, and binds lifecycle to job IDs rather than hub task state.

## Consequences

Benefit: four notify modes map cleanly onto dsh `Agent` semantics, notices survive temporary Agent absence through hub retry, `nextTurn` never wakes on its own, and untrusted worker text cannot spoof closing tags into system instructions.

Cost: per-owner FIFO buffers live in memory and clear on plugin dispose; very long sessions with undelivered `nextTurn` notices rely on bounded queue/drop policy and human turn activity to flush them.
