# Adapters

Matrix of `ADAPTERS` in `src/adapters.ts` and `SESSION_DRIVERS` in `src/drivers/index.ts`. All seven targets support `readonly`, `write`, `yolo` with default `yolo`; omitted mode uses the default and unsupported values refuse. `pi`, `codex` (`kimi-k3.2-flash`) and child `dsh` also have recorded live runs from a real `dsh` host (see [postmortem](postmortem/2026-12-dsh-port-verification.md)); `claude`, `kimi`, `codebuddy` and `qoder` are verified by offline protocol tests only, and live `claude` is never run in tests.

| Agent (`bin`) | Modes default `yolo` | Read-only bound by | Effort | Steer | Follow-up |
|---|---|---|---|---|---|
| `codex` (`codex`) | readonly–yolo | `--sandbox read-only` | off, minimal–max (session `model/list`) | app-server | yes |
| `pi` (`pi`) | readonly–yolo | `--tools read,grep,find,ls` (no OS sandbox) | off–max | RPC | yes |
| `kimi` (`kimi`) | readonly–yolo | `plan` guard + driver `reject` (subagent writes unconfined) | off–max session only | if `_meta.steering.supported` | yes |
| `codebuddy` (`codebuddy`) | readonly–yolo | `dontAsk` + `--settings` + Bash hook (best effort) | off–max ACP `thought_level`; one-shot `off` refused | `session/steer` | yes |
| `claude` (`claude`) | readonly–yolo | `dontAsk` CLI mode | low–max | stream-json | yes |
| `qoder` (`qodercli`) | readonly–yolo | `dont_ask` + tool allowlist | off, low–max (no minimal) | ≥1.2.6 stable | yes |
| `dsh` (`dsh`) | readonly–yolo | `DSH_PERMISSION_MODE` sandbox + overlay; ACP reject | off–max `reasoning_effort` | no | yes |

Except where a sandbox is named (`codex`, `dsh`), `write`/`yolo` are permission rules, not OS boundaries. Production dispatch uses persistent drivers for all seven; one-shot argv serves `buildDispatch` tests.

## codex and pi

- `codex` runs over `app-server` JSON-RPC (`CodexAppServerDriver`); session model support and effort vocabulary come from `model/list` checks, `off` maps to `none` on turn start, and steer injects into the active turn. Turn settle in one chunk is handled without double-emitting terminal state.
- `pi` runs with `--mode rpc` (`PiRpcDriver`), defaulting to `--no-extensions` so a child cannot delegate to grandchildren through configured `pi-external-agent`. `noExtensions: false` or explicit `extensions` (`-e`) are `write`/`yolo`-only; `readonly` refuses them. Model resolves via model registry options (optional `:thinking` suffix) and fails closed when unknown or ambiguous.

## kimi, codebuddy and claude

- `kimi` boots `kimi acp` (`KIMI_CODE_NO_AUTO_UPDATE=1`), sets `session/set_mode` (`readonly`→`plan`, `write`→`auto`, `yolo`→`yolo`), then `session/set_config_option` for `model` and `thinking` before first prompt. Steer uses `_session/steering` only when `initialize` top-level `_meta.steering.supported === true`. Details: [kimi.md](kimi.md).
- `codebuddy` ACP sessions use `dontAsk` (readonly) / `acceptEdits` (write) / `fullAccess` (yolo) with `session/set_config_option` for mode, model and `thought_level` (`off`→`disabled`), refusing unadvertised values before prompt. Readonly adds `--settings` allow/deny rules (denying `Edit`, `Write`, `MultiEdit`, `Notebook*`, `PowerShell`, `Agent`/`Task`/`DelegateTool`) and a PreToolUse Bash hook (`hooks/codebuddy-readonly.js`) that classifies commands heuristically; the driver also rejects residual `request_permission`. One-shot codebuddy readonly uses `default` mode with the same `--settings`. None of these is an OS sandbox.
- `claude` persistent stream-json argv carries `--verbose --permission-prompts host` with `dontAsk`/`acceptEdits`/`bypassPermissions`. Under readonly `dontAsk`, CLI permission rules and read-only Bash heuristics apply; residual host `can_use_tool` prompts under write/yolo are auto-allowed by the driver. Steer sends `priority: next`, `shouldQuery: false` user frames.

## qoder and dsh

- `qoder` persistent sessions use `-p --output-format stream-json --input-format stream-json` with lazy `system/init` after the first user frame. Steering requires stable `qodercli_version >= 1.2.6` and uses `priority: "next"`, cancelling unstarted steers via `cancel_async_message`. Details: [qoder.md](qoder.md).
- `dsh` runs ACP on the user's shared dsh home with a last `--patch` permission overlay and triple recursion guard. ACP `configOptions` validate model and `reasoning_effort`; dsh advertises no steer method, so steer always refuses. Details: [dsh.md](dsh.md).

## Enforcement and conflict rules

Driver permission asks answer mechanically by tier (`reject` for fail-closed readonly), never by prompt text. `validateDispatch` refuses concurrent write/yolo in one cwd and unlisted `mode`/`effort`, naming reasons in refusal text.
