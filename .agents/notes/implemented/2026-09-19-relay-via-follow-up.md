# Relay: worker-to-worker answer injection via follow_up

## Problem

The naive path for "A's finding reaches B" is A's answer into the coordinator transcript, then the coordinator retypes it into B's prompt. Every relay pays the coordinator's replay multiplier, and the coordinator becomes a serial bottleneck for worker-to-worker evidence exchange.

## Decision

`external_agent_follow_up` accepts `fromTaskId`, `purpose` (`reproduce` | `combine` default | `challenge`), `offset` (default 0 bytes) and `length` (default 4000, clamped 1–16000). With `fromTaskId` set the hub composes the message itself: a window from the source's latest archive (respecting recall limits) or UTF-8-safe slice of inline answer, wrapped in `relay-envelope` (loaded against target cwd) with ≤12 extracted `path:line` anchors.

Delivery uses target capability and reports honestly: `steer` for a running steer-capable owned task (honoring kimi capability and qoder 1.2.6 gates), `followUp` for a settled alive owned session, and explicit `Relay refused:` otherwise — never silently spawning a replacement task. `message` is ignored and noted in the receipt. `Task.relayDepth` targets `max(target, source+1)` and refuses when `source.relayDepth >= 2`; `relaysReceived` surfaces in status. Receipt is one compact line (bytes, 8-hex sha256 prefix, `via`, hop) plus a 500-char excerpt.

## Alternatives considered

1. **New `external_agent_relay` tool.** Strongest reason: cleaner schema without `message` being repurposed. Why rejected: an eighth tool costs prompt description space forever; the seven-tool single-surface invariant wins.
2. **Relay to one-shot CLI as a new-task prefix.** Strongest reason: reaches non-persistent targets too. Why rejected: cold start wearing relay's clothes — a full fresh dispatch is honest and callers can invoke start explicitly.
3. **Unlimited hops with per-chain token budgets.** Strongest reason: allows arbitrary fan-out topologies. Why rejected: relay chains amplify stale context silently; a hard depth cap of 2 fails closed and visibly.

## Consequences

Benefit: workers exchange anchored evidence without routing full texts through coordinator context, and hop cap bounds runaway chains.

Cost: coordinator sees compact relay receipts rather than full relayed text unless it explicitly recalls; target must be an alive session within caller's owner scope.
