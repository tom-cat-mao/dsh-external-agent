# Wait early return when watched tasks stall

## Problem

A task wedged past its `watchdogMs` (default 15m) can make `external_agent_wait` block until timeout. The dsh host model cannot interrupt its own in-flight tool call from a push message while `external_agent_wait` is still executing — steer messages land at step boundaries between tool calls. The model would sit blocked without a stall signal until timeout and might then re-issue the same wait in a loop.

## Decision

- **Stall early return** — `external_agent_wait` exits before its timeout once every running watched task is stalled (effective quiet threshold or struggle verdict, notice-due and within claim limits). Result text/details flag the stall (`stalled` kind per task) so the model can choose to wait again, steer, stop, or yield to the background watchdog.
- **Shared threshold, zero disables** — wait and the internal watchdog scanner (`scanWatchdogs`) share stall predicates and thresholds. Setting `watchdog: 0` disables stall early return as well as stall notices (safety valve).
- **Throttle** — once a wait claims a stall period it increments a per-task counter bounded by three and spaces claims by the effective threshold. A second wait inside one window does not consume another notice slot; after three claims wait stops returning on stall alone and proceeds by normal timeout/mode rules, matching the scanner's three-notice cap.
- **Scanner coordination** — while a waiter is actively observing a task, background scanner skips claiming that stall period; when wait finishes (settle/timeout/abort/early return) observation ends and the scanner can notify on the next 30s tick if still stalled.
- **Event summary line** — wait report includes events counted during wait plus last event excerpt so the model can distinguish retry storms from genuine silence.
- **Notify mode orthogonal** — `notify: "off"` suppresses push delivery only, never stall early return in wait.

## Alternatives considered

1. **Narrow wait timeout ceiling below 15m.** Strongest reason: one constant change stops long blocks. Why rejected: still guesses task duration by wall clock and forces repeated waits on healthy long tasks without ever naming the stall cause.
2. **Pure prompt guidance to avoid long waits.** Strongest reason: zero runtime code. Why rejected: guidance cannot rescue a model already blocked inside a running `wait` tool call.
3. **Escalate stall notice via steer to interrupt the tool call.** Strongest reason: keeps wait unchanged and uses existing push channel. Why rejected: dsh delivers steers at step boundaries — a running tool call cannot be preempted by `Agent.steer`.

## Consequences

Benefit: stuck background tasks surface to a waiting model before timeout, and scanner and wait share one bounded alert budget per streak.

Cost: claiming a stall period suppresses that period's scanner push, and stall verdicts remain heuristic signals for model judgment rather than automatic kills.
