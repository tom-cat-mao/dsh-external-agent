# dsh-external-agent

English | [中文](README.zh-CN.md)

A [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) plugin porting [`pi-external-agent`](https://github.com/tom-cat-mao/pi-external-agent): dispatch coding tasks to seven external agent CLIs (`pi`, `codex`, `claude`, `kimi`, `codebuddy`, `qoder`, child `dsh`), keep persistent sessions for steering and follow-ups, and watch the fleet in the Web UI.

Features: seven model tools (`external_agent_*`), per-owner lazy activation of the session-only four, owner-scoped `<system-reminder>` completion/stall envelopes, capability-index skill `external-agent`, prompt guidance section, five output-contract templates, answer archive with paged recall, `verify`, isolated git worktrees, `compare` evidence board, worker-to-worker relay, adaptive stall watchdog (no wall-clock kill), and a Web Fleet UI (7 tool cards, right-sidebar Fleet tab via `/fleet`, live SSE, session panel activity). Requires `dsh >=0.4.0-rc.2 <0.5.0` (Node `^24.22.3 || >=26.13.1`) and whichever target CLIs you use.

## Install

Verified commands on `dsh 0.4.0-rc.2` (peers come from the host; staged package bundles `typebox`/`yaml` and has zero runtime `dependencies`):

```bash
# Local prebuilt staged directory (records a link: dependency and bundle entry)
npm run stage
dsh plugin --profile web add "$PWD/dist-dsh-plugin"
# Equivalent explicit link: spec
dsh plugin --profile web add "link:$PWD/dist-dsh-plugin"

# GitHub Release tarball asset (dsh-external-agent-<version>.tgz + .sha256 published on v* releases)
dsh plugin --profile web add /absolute/path/to/dsh-external-agent-0.1.0.tgz
# Or unpack the tarball and install the unpacked package/ directory (preflights engines.dsh on disk)
tar -xzf dsh-external-agent-0.1.0.tgz && dsh plugin --profile web add "$PWD/package"
```

`dsh plugin` appends `dsh-external-agent` to the profile's `dsh.profile.bundles` and checks `engines.dsh` (directory paths preflight before pnpm runs; tarballs pass post-install compatibility verification). For a profile booted as ACP/headless, install into that profile too (e.g. `dsh plugin --profile acp add ...`). Details and verified layouts: [docs/release.md](docs/release.md).

## Usage
- Tools: `external_agent_start` (background dispatch, returns taskId), `external_agent_status` (progress, fleet summary, paged answer recall via `taskId` + `offset`), `external_agent_wait` (in-turn wait), `external_agent_compare` (2–8 agents on one brief side by side), `external_agent_steer` (step-boundary guidance), `external_agent_follow_up` (continue settled session or relay with `fromTaskId`), `external_agent_stop`.
- Lazy tools: with `lazyTools: true` (default), `start`/`status`/`stop` stay active per session and the other four activate on that session's first real dispatch. All seven tool schemas stay registered; human UI and prompt guidance adapt per owner.
- Notifications: settle and stall notices arrive in `<system-reminder><external-agent-notification>` envelopes via `Agent.steer` / `Agent.followup`, or buffer until your next message for `notify: "nextTurn"`. `notify: "off"` disables pushes. End your turn after dispatching — never sleep-poll.
- Skill & prompt: the model loads skill `external-agent` (invocable with `/external-agent`) for the full matrix and knobs; a system prompt section gives concise active-tool guidance.
- Human commands & UI: `/external-agents` (`list`, `status`, `stop`, `steer`, `follow-up`, `close` — scoped to your session, no model turn), `/external-agent-stats` (CLI-reported usage/cost), `/fleet` (pure client command opening the right-sidebar Fleet tab with live SSE, inline steer/follow-up/stop/close, paged answers, context meter and verify badges), plus custom cards on all seven tool calls and optional session panel activity.

## Agents

All seven accept `readonly` / `write` / `yolo` (default `yolo`).
| Agent | Steer | Follow-up | Notes |
|---|---|---|---|
| `codex` | yes | yes | app-server; effort checked against `model/list` |
| `pi` | yes | yes | RPC; `--no-extensions` by default |
| `codebuddy` | yes | yes | ACP `session/steer`; readonly is best-effort hook + rules |
| `qoder` | ≥1.2.6 stable | yes | stream-json; version gate on steer only |
| `kimi` | if advertised | yes | ACP `_session/steering` when `_meta.steering.supported` |
| `claude` | yes | yes | stream-json; effort low–max |
| `dsh` | no | yes | ACP `configOptions` model/effort; triple anti-recursion guard |

Verification status: live `dsh` host (`kimi-coding/k3.2-flash`) tested with real child `pi` (`kimi-coding/k3.2-flash`), child `codex` (`kimi-k3.2-flash`, start/wait/follow_up/steer/readonly sandbox) and child `dsh` (anti-recursion A/B/C + live turns); Web UI verified in real Chromium (`dsh web`). `claude`, `kimi`, `codebuddy`, `qoder` are offline-protocol-verified only (live `claude` deliberately never run). See [docs/postmortem/2026-12-dsh-port-verification.md](docs/postmortem/2026-12-dsh-port-verification.md).

## Config, templates and worktrees
- `lazyTools` is a Schemastery `.volatile()` boolean (default `true`). Set it in profile `cordis.patch.yml` (`- id: external-agent` / `config: { lazyTools: false }`) or via `settings/update`; changes apply live.
- Template overrides: `<project>/.dsh/external-agent/templates/<name>.md` → `~/.dsh/external-agent/templates/<name>.md` → builtin (`evidence-research`, `verify-report`, `review-report`, `relay-envelope`, `board-entry`).
- `isolate: true` creates `<git-toplevel>/.external-agent/worktrees/<taskId>` on branch `ea-<taskId>`; never auto-merged or deleted. Stored answers live under `$DSH_HOME/external-agent/<ownerId>/answers/`.

## Development

```bash
npm install
npm run build        # esbuild host lib/index.js + client lib/client.js
npm run typecheck    # tsc --noEmit
npm test             # offline node:test suite
npm run stage        # dist-dsh-plugin/
npm run smoke        # offline smoke (+ real-dsh --dump-config/ACP unless --no-real-dsh)
```

Dev baseline re-verified offline on `@deepseek-ai/dsh-*` `0.4.1-alpha.1` + `@deepseek-ai/cordis` `4.3.1-alpha.3` devDeps via `npm run typecheck`, `npm test`, `npm run build`, `npm run stage` and `npm run smoke -- --no-real-dsh`; `engines.dsh` remains `>=0.4.0-rc.2 <0.5.0` and live model tests above remain on `dsh 0.4.0-rc.2`.

Docs: [AGENTS.md](AGENTS.md) · [docs/architecture.md](docs/architecture.md) · [docs/host-plugin.md](docs/host-plugin.md) · [docs/fleet.md](docs/fleet.md) · [docs/adapters.md](docs/adapters.md) · [docs/capabilities.md](docs/capabilities.md) · [docs/release.md](docs/release.md) · [.agents/notes/](.agents/notes/)

License: MIT
