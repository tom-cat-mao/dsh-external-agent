# dsh port verification — December 2026

Honest scope of automated and manual verification for `dsh-external-agent` on DeepSeek Harness `0.4.0-rc.2`. Default `npm test` and release smoke stay offline with zero model calls.

## What happened

- **Offline suites (`npm test`)** cover adapter argv/policy matrices, drivers (pi RPC, codex app-server, ACP dialects, stream-json) against fake CLIs, permission hooks, archive byte paging, templates, owner-scoped task rules, `steer`/`followUp`/`nextTurn` bridge envelopes, lazy registry sets, fleet service/HTTP/SSE, client store/cards and budget checks. Temp dirs stay under `.dev/test-tmp` and are deleted in `finally`/`afterEach`.
- **Real `dsh 0.4.0-rc.2` offline checks (`npm run smoke`)** use an isolated scratch `DSH_HOME` under `.dev/test-tmp` (no copied credentials, zero LLM turns): prove `dsh plugin` `link:` install, `external-agent` bundle row enabled, non-insert `--patch` disabling it, and ACP `initialize` + `session/new` handshake. Staged `.tgz` layout and `engines.dsh` preflight run on `0.4.0-rc.2`.
- **Live host → child `pi` E2E** (`scripts/e2e-live.mjs`, opt-in): real `dsh` host on `kimi-coding/k3.2-flash` dispatching child `pi` (`kimi-coding/k3.2-flash`):
  - Dispatch/wait/verify/archive and per-session lazy activation (3 tools at `agent` creation, 7 after first real dispatch); archive contained the marker and long text.
  - ACP `notify: "followUp"` push arrived as `session/update` after the initial prompt settled without a second `session/prompt`, persisted `source.kind: "external-agent"`, and woke an assistant turn quoting token `T2`.
  - Mid-run `external_agent_steer` returned `steered: true` and the steered marker appeared in the archived answer; a second concurrent ACP session saw only its own task list.
- **Live child `dsh` target** (real `dsh 0.4.0-rc.2` child processes):
  - Anti-recursion proven in three real configurations: unmodified row mounts 7 plugin tools (35 total tools); last `--patch` `- id: external-agent, disabled: true` alone prevents mounting (28 tools); `DSH_EXTERNAL_AGENT_CHILD=1` with the row enabled also prevents mounting via `apply` early return.
  - Child process env confirms `DSH_EXTERNAL_AGENT_CHILD=1`, per-tier `DSH_PERMISSION_MODE`, `DSH_TELEMETRY_DISABLED=1`, `DSH_HOME` tombstoned, ambient `KIMI_CODING_API_KEY` inherited. Child `readonly` OS sandbox blocked `touch` (`Operation not permitted`) while `write` succeeded; ACP effort `low` forwarded (`reasoningEffort: "low"`).
  - Live model turns from a `dsh` host: child `dsh` model selectors are opaque JSON array strings from `session/new` `configOptions`. A default `acp` profile advertises `deepseek-official` models (e.g. `["deepseek-official","deepseek-v4-flash"]`), which returned the requested exact token through `external_agent_start` + `wait`. With an extra `--patch` provider config advertising `kimi-coding`, selector `["kimi-coding","k3.2-flash"]` also returned `KIMI_CHILD_OK`. An unknown/unconfigured selector fails fast in ~1s without a prompt; `stop` escalation reaps child in ~2.2s with zero orphans.
- **Live child `codex` target** (`scripts/e2e-codex-live.mjs`, `codex-cli 0.180.0`, model `kimi-k3.2-flash` via configured provider `tomcatnewapi` and inherited `TOMCAT_API_KEY` env only, never written to files):
  - Real `dsh` host (`kimi-coding/k3.2-flash`) ran `start` (`readonly`, `model: "kimi-k3.2-flash"`, `notify: "off"`) → `wait` → `follow_up` → `wait`: exact answers `CODEX_K32_A_7741` and `CODEX_K32_B_8852`, with lazy tools activating for the session after first dispatch. Host `onExit` left zero `codex app-server` processes.
  - `readonly` sandbox blocked file creation (`forbidden.txt` absent on disk, answer `READONLY_DENIED`), and mid-run `external_agent_steer` redirected an active counting run to return `STEER_CODEX_OK`.
- **Real Chromium E2E (`dsh web`)** — bundle assets loaded through the host module-table loader; custom tool cards rendered with `Open in Fleet`/`Stop`, right-sidebar Fleet tab showed live SSE updates without page reload, session-panel `External agents` badge and slash command outputs rendered, and `/fleet` opened the Fleet pane.

## Unverified

- **Live Claude Code (`claude`)** — never run with inference. Adapter argv and stream-json driver are verified against fake binaries only; nothing here claims live `claude` success.
- **Live `kimi`, `codebuddy`, `qoder`** — not run against live model inference; verified by offline protocol and capability-gate tests only. `codex` models outside `kimi-k3.2-flash` and `dsh` third-party provider selectors depend on user profile configuration and were not tested.
- **Long-horizon soak** — multi-minute live runs and concurrent ACP sessions are verified, not multi-hour load or long HMR churn.
- **Windows runtime** — not exercised; development and CI gates run on macOS and `ubuntu-latest`.

## What the implementation rests on

- **Pinned `0.4.0-rc.2` host contracts** — Cordis named exports and volatile Schemastery `Config`, `defineTool` parameter/output DSL, `AgentToolRegistry` scoped by `Agent` object via `ctx.tools.include`, `ctx.systemPrompt.section`, `ctx.skills.register`, `ctx.commands.register`, `/api` authenticated HTTP/SSE and `Agent.steer`/`followup`.
- **Mechanical enforcement points** — child sandbox/CLI flags, driver permission-deny replies, fail-closed composition probes, and the child-`dsh` triple recursion guard rather than prompt text.
- **Reproducible verification boundaries** — default `npm test` and `smoke` are hermetic and offline; live checks are opt-in scripts reported above without generalizing to untested CLIs.
