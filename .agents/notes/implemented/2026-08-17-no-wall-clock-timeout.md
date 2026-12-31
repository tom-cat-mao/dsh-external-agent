# No wall-clock timeout

## Problem

A dispatched external agent can run for minutes or hours, and the hub cannot tell from the outside whether it is working or stuck. A wall-clock limit is the obvious control, but any duration is a guess about work the hub cannot see: too short kills legitimate long tasks, too long fails to help. Inherited from `pi-external-agent`'s hub semantics.

## Decision

Tasks have no wall-clock timeout. They run to completion, until the model stops them, or until the owning session or plugin ends. A stall watchdog notifies the owning dsh Agent when a running task has been quiet for its effective watchdog threshold (`watchdog` default 15m), so the model decides whether to stop a task after being told it went quiet. `external_agent_wait` exists for when an answer is needed inside the current turn; ending the turn otherwise is safe because settle and stall notifications re-invoke the owner Agent. Sleep-polling is the anti-pattern both shapes replace.

## Alternatives considered

1. **Hard wall-clock timeout with auto-kill.** Strongest reason: simple and bounds resource use — no task can occupy a slot indefinitely, and the behavior is easy to reason about. Why rejected: it kills legitimate long tasks and long compactions, and the hub cannot judge task health better than the model after a stall notice; killing quiet-but-working tasks loses work.
2. **No watchdog at all.** Strongest reason: less code — no scanner, no quiet tracking, no `watchdogMs` plumbing. Why rejected: a silently stuck task would never re-invoke the model, so ending the turn while tasks run would be unsafe and recovery would devolve into polling.
3. **Host `timeoutMs` on dsh `defineTool` as the backstop.** Strongest reason: built-in harness timeout enforcement with no hub timer. Why rejected: dsh's timeout policy bounds the coordinator's own tool call, not an already-dispatched background child, and would cut off `external_agent_wait` arbitrarily.

## Consequences

Benefit: tasks and compactions are never killed on a timer, and the stop decision sits with the model, which can weigh progress, cost and intent together.

Cost: a quiet task can run indefinitely unless someone acts; the watchdog only warns (at most three notices per stall streak), and callers needing answers now rely on `external_agent_wait` or explicit `external_agent_stop`.
