# One settle, one delivery: wait receipts claim the notification

## Problem

A settle landing while `external_agent_wait` is watching would otherwise be delivered twice: once in the wait tool's return value and again via a push message through the owner's dsh `Agent` (`steer` or `followUp`). The coordinator pays context twice, and the second copy can arrive as a spurious steer right after the model already read the answer. Yet wait may time out or be aborted before delivering anything, so push delivery cannot simply be disabled for watched tasks.

## Decision

- `Task.waiters?: Set<symbol>` — internal bookkeeping, absent from task snapshots, status text and receipts.
- `external_agent_wait` registers one token per watched task in its synchronous prologue before any `await`, so a racing settle cannot slip a push past registration.
- Settle notification returns early while `waiters.size > 0`: no push is sent and task stays in held state (`state !== "running" && !notified`).
- Wait finish logic is idempotent and runs on settle, timeout, early stall return and abort. It drops the waiter's tokens, then per watched task skips running, already-notified or `notify: "off"` tasks, releases held delivery on abort by re-running settle notification, and otherwise claims delivery (`notified = true`, drops pending notification id — the receipt is the delivery).
- Only tasks already settled at finish are claimed: `mode: "any"` and timeouts leave still-running tasks armed for their own later push. Held tasks pending across owner remount or shutdown are re-driven through `pendingNotificationIds` / `retryPendingNotifications`.
- Wait report includes verify and worktree lines so the receipt replaces the push content-equivalently.

## Alternatives considered

1. **Prompt discipline: tell model to pass `notify: "off"` when planning to wait.** Strongest reason: zero mechanism code. Why rejected: relies on model foresight before dispatch and leaves duplicate pushes whenever model forgets; mechanism must enforce the invariant.
2. **Temporarily flip `task.notify` to `"off"` during wait and restore at finish.** Strongest reason: reuses existing tombstone field without new set. Why rejected: mutates caller-visible `notify` reported in status/receipts and requires un-tombstoning settles on abort — more state, not less.
3. **Delayed push with grace window cancelled if wait starts.** Strongest reason: also dedupes waits starting right after settle. Why rejected: delays every normal fire-and-forget notification by an arbitrary timer and still races waits later than the window.

## Consequences

Benefit: a wait that returns an answer guarantees no duplicate push for that settle, while aborted/timed-out waits safely fall back to push delivery.

Cost: an abort after partial streaming can push an answer the caller partly saw — duplicate on abort is the safe direction; internal `waiters` set must be cleaned in `finally` so tasks never stay held forever.
