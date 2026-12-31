# Adaptive stall detection: two clocks, a struggle verdict, a cadence threshold

## Problem

A single fixed quiet timeout leaves two blind spots: a task emitting retry warnings while its real work is wedged still looks active to the model, and a chatty task that goes silent is only noticed after the full default watchdog (15m) regardless of its own normal step cadence.

## Decision

- **Dual clock** — track `lastEventAt` (any parsed event, including usage/warnings) and `lastMeaningfulEventAt` (message/reasoning/tool only). Both start at `startedAt`.
- **Struggle verdict** — `watchdogMs > 0 && lastEventAt > lastMeaningfulEventAt && now - lastMeaningfulEventAt >= STRUGGLE_MS` (5m). Retry loops typically space attempts 60–120s apart, so 5m tolerates several attempts; pure silence with no noise stays *quiet*, not *struggling*.
- **Adaptive quiet threshold** — median of the last 16 meaningful-event gaps; with at least 5 samples use `min(max(8 × median, 3m), watchdogMs)`, else `watchdogMs`. Factor 8 tolerates one long step, 3m floor keeps a multi-minute build from reading as stalled, and `watchdogMs` is always the ceiling.
- **Shared verdicts** — wait early-return and the 30s scanner report the same kinds (`quiet` or `struggling`), wording distinguishes `quiet for X` from warnings-only with last meaningful excerpt, and Fleet DTOs carry `stallKind`.
- **One budget** — notices are spaced by the threshold that produced them and capped at `MAX_WATCHDOG_NOTICES` (3) per streak anchored to the kind's clock; error noise cannot reset a struggling anchor. `watchdog: 0` disables both kinds; `notify: "off"` gates push delivery only.

## Alternatives considered

1. **One fixed threshold for every task.** Strongest reason: one number is predictable and needs no cadence state. Why rejected: any fixed value is either too tight for long builds or too loose for chatty agents, while missing the retry-storm pattern.
2. **Lower default watchdog to a few minutes.** Strongest reason: one-line change, no median tracking. Why rejected: penalizes slow builds globally and still cannot distinguish busy silence from a retry storm.
3. **Protocol liveness ping per CLI.** Strongest reason: measures process health directly instead of inferring from output. Why rejected: no portable ping across seven drivers, adds per-CLI protocol work and permission questions, and a process wedged in a retry loop would still answer — liveness is not progress.

## Consequences

Benefit: retry storms are surfaced accurately as struggling, chatty tasks get cadence-sensitive quiet detection, and wait callers and notification recipients see consistent verdicts.

Cost: a chatty task entering a long silent build can trip the 3m floor — bounded by the 3-notice cap and event-profile lines in wait reports. Minute-scale logic is tested without real sleeping via injectable clock / `stallTestApi` predicates.
