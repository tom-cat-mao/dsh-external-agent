# JSON-RPC: route by method first, allow string request ids, surface error data

## Problem

`JsonRpcConnection.handleLine` in `src/drivers/base.ts` originally matched inbound messages against the pending-request table by `id` before checking `method`. Both ends of a JSON-RPC link number their own requests independently, so ids collide: a harness counting its requests from a small integer counter (dsh or codebuddy emitting several `session/request_permission` calls inside one turn) hands one the id of our pending `session/prompt`. Reading that request as the prompt's reply settles the turn early on non-result data and leaves the permission escalation unanswered. Separately, JSON-RPC 2.0 allows string ids (`codex` app-server `RequestId` is string or number) and error `data` often carries the real cause.

## Decision

Route by message shape first in `handleLine`:

- Any object with string `method` is a request or notification, never a reply, even when `id` matches a pending entry.
- If it also has `typeof msg.id === "number" || typeof msg.id === "string"`, dispatch to `requestCbs` so handlers answer it with matching id type (`respond`/`respondError` echo the original `id` verbatim).
- A method-bearing message with no id (or null id per dialect handling) dispatches to `notificationCbs` and returns.
- Only messages without a method are candidates for pending-table match by numeric request id. Rejections format `error.message` plus `errorDataDetails(error.data)`: string `data` directly (≤500 chars) or `data.details` string / JSON-encoded object, so wrapper messages like generic auth/policy failures surface their inner cause.

## Alternatives considered

1. **Namespace our request ids high (e.g. from 1e9).** Strongest reason: avoids small-counter collisions without changing routing order. Why rejected: bets on an unobservable peer counter — another harness can reach that range and reintroduce silent turn corruption.
2. **Pending-table match first, fall back to method dispatch on miss.** Strongest reason: smallest diff and keeps replies on fast path. Why rejected: preserves wrong precedence — the failure case is precisely when `id` DOES match a pending request, so fallback never runs for it.
3. **Reject string request ids or ignore `error.data`.** Strongest reason: narrower handling assumptions. Why rejected: codex legitimately sends string ids, and discarding `error.data` hides quarantine/auth details callers need in refusal and failure text.

## Consequences

Benefit: peer requests can never be consumed as prompt replies for any JSON-RPC dialect (codex app-server and all ACP dialects), string-id requests are answered correctly, and protocol errors carry actionable `data` detail.

Cost: relies on the JSON-RPC 2.0 rule that responses carry no `method`; `pi-rpc` and stream-json drivers use their own framing and are unaffected.
