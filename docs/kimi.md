# Kimi ACP contract

Contract for child `kimi` from `@moonshot-ai/kimi-code@2.11.1` source (`packages/acp-server/src/`, `agent-core-v2` permission/plan code). Driver is the shared ACP session driver (`src/drivers/acp.ts`, kimi dialect). Verified here by offline protocol tests only; live `kimi` runs were not executed in this environment.

## Session and tiers

Dispatch boots `kimi acp` with `KIMI_CODE_NO_AUTO_UPDATE=1`; setting `effort` deletes `KIMI_MODEL_THINKING_EFFORT` from child env. ACP sessions are interactive, so permission asks arrive as `session/request_permission`.

Configure order between `session/new` and first `session/prompt`: `session/set_mode`, then `session/set_config_option` `configId: "model"` (when `model` set), then `configId: "thinking"` (when `effort` set). Any rejection fails start before prompt. Managed/configured boot modes are tolerated via `session/set_mode` rejection handling except `plan`→`plan` (`data.details` `Already in plan mode`), tolerated only when requesting `plan`. One-shot `-p` pins no tier and refuses effort; production never selects it.

| Requested | `modeId` | Bound by |
|---|---|---|
| `readonly` | `plan` | Plan guard vetoes Write/Edit (plan file excepted), `TaskStop`, `CronCreate`/`CronDelete` before asks; driver `reject` on `session/request_permission` |
| `write` | `auto` | `auto-mode-approve` approves and skips `ask` rules; `AskUserQuestion` policy-denied; `deny` rules bind; managed `ask` prompts allowed by driver |
| `yolo` | `yolo` | Dangerous Bash, sensitive files, `.git` paths and `ask` rules ask and driver approves once; `AskUserQuestion` answered with first option |

In `plan`, authorization hooks run before policy chain: plan guard and ExitPlanMode review beat allow rules. `bash-read-only` and `DEFAULT_APPROVE_TOOLS` (`Agent`/`AgentSwarm` included) run unasked. Non-read-only Bash, sensitive/git paths and `ask` rules offer `reject`. Driver `reject` picks optionId `reject`, then `reject_once`/`reject_always` or `reject*` excluding `reject_and_exit_plan`, else `cancelled`. Driver `allow` prefers kind `allow_once`, optionId `allow`, then other `allow*` kinds.

## Steering (`_session/steering`)

Advertised at **top-level** `_meta: { steering: { supported: true } }` on `initialize` (not inside `agentCapabilities`). Driver sends `_session/steering` `{ sessionId, prompt: [{ type: "text", text }] }`.

- Unadvertised: `steerUnavailableReason` set; hub, relay and `driver.steer` refuse without RPC; follow-up works.
- `{ outcome: "injected" }` → `accepted: true`, leaving `activePromptId`/`active`/settle untouched.
- `{ outcome: "promptRequired", reason: "noRunningTurn" }` → `accepted: false` naming the ended turn so caller uses `external_agent_follow_up`.

Original `session/prompt` stays open across initial plus steered continuation turns, resolving once with combined answer. Concurrent `session/prompt` is never used (kimi rejects `-32600` `another turn is already in progress`). `session/cancel` cancels active and steered turns together.

## Model, effort, notices, usage and errors

- Model option `id: "model"`: `value` is raw alias sent verbatim; `name` is display label. Unknown id rejects `-32602`. `modelSeen` maps `currentValue` to option `name` (fallback `value`).
- Thinking option `id: "thinking"` offers `["off", ...supportEfforts]` or `["off", "on"]` (`off` omitted if `alwaysThinking`; option omitted if `thinkingSupported` false). Effort is sent only when advertised, else start fails pre-prompt. Responses return `{ configOptions }`.
- `clientCapabilities.session.notices = {}` routes retry/auto-review notices to `sessionUpdate: "notice"`; driver emits `warning` events instead of polluting answer buffer. Partial buffer flushes before failed settle.
- `stopReason` is `end_turn`/`cancelled`/`refusal` → `done`/`cancelled`/`failed`. Non-auth failure rejects `-32603` with engine message; post-cancel failure maps to `cancelled`.
- `usage_update { used, size }` after settle updates context tokens/window only, never meter samples.

## Auth hint

Logged-out `session/new` or auth failure rejects `-32000` (`authRequired`) with `Authentication required` (optional `: <detail>`). Driver matches login/auth/credential/API-key wording and appends `kimi login` guidance.

## Known limitation and verification status

**Delegated subagent writes under readonly**: `Agent`/`AgentSwarm` are auto-approved via `DEFAULT_APPROVE_TOOLS` without asking. Subagents inherit `manual` mode but not plan state, and `git-cwd-write-approve` approves workspace Write/Edit without `session/request_permission`. Delegated writes inside a git cwd can run under readonly unseen by driver (subagent Bash asks still reach driver and are rejected). Receipt `sessionPolicy` and matrix state this: kimi readonly is not an OS sandbox.

Adapter mode/effort tables, configure sequence, steering outcomes and auth hints pass offline fake-CLI tests here. Live readonly file guard, live mid-turn steer and live `kimi` model turns remain unverified in this environment (see [postmortem/2026-12-dsh-port-verification.md](postmortem/2026-12-dsh-port-verification.md)).
