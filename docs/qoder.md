# Qoder stream-json contract

Contract for child `qoder` (`qodercli` 1.2.7 line) over `-p --input-format stream-json` in `src/drivers/stream-json.ts` and `src/adapters.ts`. Verified here by offline scripted protocol tests only; live `qoder` runs were not executed in this environment.

## Invocation and framing

One-shot argv is `qodercli -p <task> --output-format stream-json`; persistent sessions use `qodercli -p --output-format stream-json --input-format stream-json` with no prompt in argv. Each turn frame is one LF JSON line: `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"..."}]},"parent_tool_use_id":null,"uuid":"<uuid>"}`.

## Lazy handshake

On 1.2.6/1.2.7 headless stream-json the CLI rejects `initialize` control requests (`control_response` `subtype: "error"`, `error_code: "unsupported_request"`). Init is lazy: starts after first non-empty user message and emits `system`/`init`. Driver sends first user frame immediately, holds `booting` until `system/init` (120s timeout or exit fails start), then resolves `start()` with turn 1 active. It never sends `initialize`.

`system/init` carries `qodercli_version`, `model`, `tools`, camelCase `permissionMode` (`dontAsk`/`acceptEdits`/`bypassPermissions`) and `["interrupt_receipt_v1", "interrupt_cancel_queued_v1"]` capabilities.

- `permissionMode` must match requested tier (`readonly`→`dontAsk`, `write`→`acceptEdits`, `yolo`→`bypassPermissions`). Mismatch in boot kills child and rejects `start()`; mismatch after boot fails turn and kills child.
- Pre-init auth/startup failure emits synthetic `system/init`, `<synthetic>` assistant error and `is_error: true` result. Boot handler suppresses synthetic errors, never emits fake `done`/`message`, and rejects `start()` with the auth message.

## Turn and result records

`result` settles a turn. Accepted terminals: `subtype: "success"` with string `result` or `is_error: true`; `error_during_execution`, `error_max_turns`, `error_max_budget_usd`, `error_max_structured_output_retries`; or any `is_error: true` with subtype. Missing/empty/non-string `subtype` ignored. `failed` requires `is_error: true`, error subtype or parser `error` — plain `success` is not failed from fallback text. Failure payloads carry `errors: string[]` without `result`; parser joins `errors`, then `result`, `error_message`, `terminal_reason`, subtype.

- All-zero `usage` emits no usage/cost/context event; non-zero counts map to `in`/`out`/`cached`.
- `total_cost_usd` is always `0` on Qoder (credits are `total_credits`), so no cost attaches; `modelUsage[*].contextWindow` is `0`, leaving `contextWindow` undefined.
- Main `aborted: true` not superseded by complete main message → `cancelled`; synthetic main API error fails turn. Child-assistant errors (`parent_tool_use_id` non-null) do not settle main turn.

## Steering and unstarted-steer cleanup

`steer` sends one user frame with `priority: "next"`, `shouldQuery: false` (never `"now"`, never interrupt). Verified 1.2.7 headless pump reads `priority` and drops `shouldQuery`: step-boundary drains inject into active AgentLoop and mark consumed so pump never re-runs them.

Receipts say queued/sent at next step boundary, never confirmed applied. Because `shouldQuery` is dropped, late steers would otherwise run as new turns: driver tracks steer `uuid`s, marks started on `command_lifecycle` `state: "started"`, drops on `completed`/`cancelled`/`discarded`, and sends best-effort `cancel_async_message` (`message_uuid`) for still-unstarted steers at settle and before next `followUp`.

## Version gate

`external_agent_steer` requires stable `qodercli_version` ≥ **1.2.6** from `system/init` (`QODER_STEER_BASELINE = "1.2.6"`). Qoder 1.2.0–1.2.5 read stdin sequentially and await each turn before reading next line, leaving steers and interrupts unread until turn end. Missing, malformed, prerelease or older versions refuse steer only with reported version; start, status, follow-up and stop work.

## Cancel, permissions and trust

- Cancel sends `interrupt` control request `cancel_queued: true`; non-empty `still_queued` response emits warning. `cancel()` during boot kills child so lazy turn never runs.
- Inbound `can_use_tool` echoes `request_id`: `deny` on readonly/write, `allow` on yolo. Missing `request_id` fails turn (or boot) and stops process.
- `readonly` argv: `--permission-mode dont_ask` (internal `dontAsk`) + `--tools Read,Grep,Glob,WebSearch,WebFetch` + `--disallowed-tools mcp__*,Agent` + `--strict-mcp-config --mcp-config '{"mcpServers":{}}'` + `--settings '{"disableAllHooks":true}'` (also disables statusLine). `write` = `accept_edits`; `yolo` = `bypass_permissions`. Non-TTY `-p` auto-trusts cwd; driver still checks `init.permissionMode`.

## Verification boundary

Offline tests cover framing, lazy init timeout/mismatch, version gate, `cancel_async_message` cleanup and `can_use_tool` handling. Historical upstream qoder live probes are recorded in [postmortem/2026-09-qoder-live-verification.md](postmortem/2026-09-qoder-live-verification.md). Live mid-run steer and post-steer follow-up on qodercli ≥ 1.2.6 remain unverified in this environment.
