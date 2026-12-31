# Qoder steering: stable 1.2.6 version gate

## Problem

Mid-run steering over Qoder's `-p --input-format stream-json` channel relies on the CLI's concurrent input pump reading `priority` between step boundaries. Qoder 1.2.0–1.2.5 read stdin sequentially and `await` each turn before reading the next line, so steer frames sit unread until the turn ends. Prerelease or unknown version strings cannot be assumed to run the concurrent pump, and headless Qoder drops `shouldQuery` so delivery claims are delicate.

## Decision

Send a steer only when `system/init` announces a stable `qodercli_version` at or above **1.2.6** (`QODER_STEER_BASELINE` in `src/drivers/stream-json.ts`). Missing, malformed, prerelease or older versions refuse `external_agent_steer` with the reported version and reason; start, status, follow-up and stop are unaffected. Steer sends `priority: "next"`, `shouldQuery: false` and receipts say queued/sent — never confirmed applied. Because `shouldQuery` is dropped, unstarted steer `uuid`s are tracked via `command_lifecycle` and cancelled with `cancel_async_message` at turn settle and before the next follow-up.

## Alternatives considered

1. **Ungated steering on all 1.2.x builds.** Strongest reason: maximizes steer availability including 1.2.0–1.2.5. Why rejected: on sequential readers the steer is only read after the turn ends, so the receipt would claim mid-run guidance for a message that lands as a later turn.
2. **`priority: "now"` interrupt instead of gate.** Strongest reason: immediate delivery with no version dependence. Why rejected: steer is step-boundary guidance, never an interrupt — `"now"` cancels in-flight tool execution and breaks the steer contract.
3. **Legacy ACP transport for Qoder steer.** Strongest reason: reuse the JSON-RPC ACP stack already used by kimi/codebuddy/dsh. Why rejected: Qoder's production driver here is stream-json and ACP integration targets editor sessions without equivalent headless steer semantics.

## Consequences

Benefit: steer refusals are deterministic and honest for builds that cannot read stdin concurrently, and unstarted steers never fire as surprise follow-up turns after settle.

Cost: users on older or prerelease qodercli lose steer (not follow-up), and new Qoder releases must keep passing the three-part numeric comparison to remain steerable.
