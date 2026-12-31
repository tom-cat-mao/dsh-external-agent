# Qoder live verification — September 2026

Historical record inherited from upstream `pi-external-agent` live probes of the Qoder stream-json driver (driver protocol behavior is host-independent and carries over to this port).

## What happened

- **qodercli 1.0.18 probes** — startup, permission and follow-up paths were exercised by hand. The runs were blocked by the test account's restrictions before any model output, and the 1.0.18 binary's inbound user-message schema declared `priority` but not `shouldQuery`, so its steering delivery contract could not be confirmed from that binary.
- **Intermediate qodercli 1.1.x channel** — early probes used the legacy SDK-worker channel with a ≥1.1.49 steering assumption; Qoder 1.2.7's `-p --input-format stream-json` headless protocol replaced that channel and rejects `initialize` control requests on startup (lazy `system/init` after first user message instead).
- **qodercli 1.2.6 / 1.2.7 headless pump analysis** — static inspection of 1.2.7 confirmed the concurrent stream-input pump reads `priority` (`next` default) and **drops `shouldQuery`**. Step-boundary drains inject steered prompts into the active AgentLoop and mark them consumed, whereas an unstarted steer left after the last drain would run as a new turn. That finding produced the stable `qodercli_version >= 1.2.6` gate (`QODER_STEER_BASELINE`) plus `cancel_async_message` cleanup at turn settle and before follow-up.
- **Inference blocked** — test account credits were exhausted on the live verification account, so the CLI refused model inference before any tool call. No live mid-turn steer reached a model, and no follow-up after a live steer could be attempted on ≥1.2.6.

## Unverified

- Live-model mid-run steering on qodercli ≥ 1.2.6.
- Follow-up after a steering message on qodercli ≥ 1.2.6.
- Live observation of `command_lifecycle` transitions for real steered frames against a responding model.

Both paths were exercised only by offline scripted protocol tests (`src/drivers/stream-json.ts` fake-process suites) and hand-driven probes that stopped short of inference.

## What the implementation rests on

- Qoder's stream-json input contract: `priority: "next"` + `shouldQuery: false` user frames, and `-p --input-format stream-json` NDJSON framing.
- Inspected `@qoder-ai/qodercli` 1.2.7 wire behavior: lazy `system/init` carrying `qodercli_version` and camelCase `permissionMode`, concurrent input pump, `command_lifecycle` states and `cancel_async_message` control frame.
- `permissionMode` equality check against requested tier on `system/init` (`dontAsk`/`acceptEdits`/`bypassPermissions`) so permission mismatches fail boot rather than silently widening tier.
- Offline protocol tests in this repository covering lazy handshake, permission-mode mismatch, `result` settle subtypes, version-gate refusals (missing/malformed/prerelease/<1.2.6), `priority: "next"` steer frames, unstarted-steer cancellation and `can_use_tool` answers.

Follow-up rule: live steering and post-steer follow-up stay listed as unverified until run against an account with inference credits on stable qodercli ≥ 1.2.6; passing offline tests never upgrades this status. When run in an environment permitted to use qoder live, record observed `qodercli_version`, `permissionMode` and `command_lifecycle` states alongside `cancel_async_message` outcomes.
