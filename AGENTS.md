# AGENTS.md

Working rules for agents editing this repository (`dsh-external-agent`, a DeepSeek Harness plugin).

## Layout

- `src/index.ts` — Cordis plugin entry: named `name`, `inject`, `Config` (`lazyTools` volatile schema), `apply` (child guard first, hub bridge, lazy tools, skill, guidance, commands, HTTP/SSE, disposal).
- `src/platform/` — dsh glue: `tool-runner.ts` (`defineTool` bridge + `runHubTool`), `lazy-tools.ts` (`AgentToolRegistry` per-owner active sets), `host-bridge.ts` (`Agent.steer`/`followup`, `<system-reminder>` envelopes, `agent/pre-step` `nextTurn`), `http-rpc.ts` (`/api/external-agent/{action,state,events}`), `skills.ts`, `prompt-guidance.ts`, `commands.ts`, `fleet-service.ts`.
- `src/client/` — Web bundle (`lib/client.js`): 7 `tool.call.toolview` cards, right-sidebar Fleet tab (`external-agents`), `/fleet` client command, locale, styles, session panel activity.
- `src/hub/` — `tools.ts` (seven `HubToolSpec`s), `registry.ts` (owner-scoped tasks, settle finalize, stall watchdog, worktrees), `reporting.ts`, `shared.ts`, `host-types.ts`.
- `src/adapters.ts`, `src/dsh-launch.ts` — per-CLI argv/policy (`ADAPTERS`), dsh child launch overlay + recursion disable + `--dump-config` anchor.
- `src/drivers/` — persistent stdio drivers (`pi-rpc`, `codex-app-server`, `acp`, `stream-json` for claude/qoder), `SESSION_DRIVERS`.
- `src/artifacts.ts`, `src/templates.ts`, `src/fleet.ts`, `src/meter.ts` — answer archive/paging, template loader, fleet snapshot model, usage meter.
- `templates/`, `skills/external-agent/SKILL.md`, `hooks/codebuddy-readonly.js` — five builtin templates, capability-index skill (registered via `ctx.skills.register`), codebuddy readonly Bash hook.
- `scripts/build.mjs`, `scripts/stage-package.mjs`, `scripts/smoke-release.mjs` — esbuild bundles (`lib/index.js`, `lib/client.js`), `dist-dsh-plugin/` staging, offline smoke.
- `test/` — `node:test` TypeScript suites (native type stripping, offline by default).

## Commands

- `npm run build` — build `lib/index.js` and `lib/client.js`.
- `npm run typecheck` — `tsc --noEmit` (erasable TS only, `.ts`/`.tsx` import specifiers).
- `npm test` — full offline suite (`node --test "test/**/*.test.ts"`); run single file with `node --test test/<file>.test.ts`.
- `npm run stage` and `npm run smoke` — stage prebuilt package and smoke it (`npm run smoke -- --no-real-dsh` skips the real-`dsh` offline check).
- `node scripts/e2e-live.mjs` / `node scripts/e2e-codex-live.mjs` — opt-in live model E2E (`pi` or `codex` child); manual only, never run in CI/`npm test`.

Release: push `vX.Y.Z` matching `package.json` `version` (or `workflow_dispatch` `tag`) → [.github/workflows/release.yml](.github/workflows/release.yml) gates, stages, smokes, packs `.tgz` + `.sha256` into GitHub Release. Never `npm publish`. Details: [docs/release.md](docs/release.md).

## Invariants

- **No wall-clock kill.** Tasks run to settle/stop; stall watchdog (default 15m) notifies the owning model, which decides. See [.agents/notes/implemented/2026-08-17-no-wall-clock-timeout.md](.agents/notes/implemented/2026-08-17-no-wall-clock-timeout.md).
- **Permission tiers enforced mechanically** by target sandbox/CLI rules or driver protocol denials, never prompt requests; unprovable readonly/write refuses. See [docs/adapters.md](docs/adapters.md).
- **One tool surface with seven tools** and an `agent` enum, owner-scoped per dsh agent/session. See [.agents/notes/implemented/2026-08-17-single-tool-surface.md](.agents/notes/implemented/2026-08-17-single-tool-surface.md) and [.agents/notes/implemented/2026-12-31-dsh-owner-scoped-tasks.md](.agents/notes/implemented/2026-12-31-dsh-owner-scoped-tasks.md).
- **Host peers stay external, third-party code bundled**: `@deepseek-ai/*` peers resolve from the host; `typebox`/`yaml` inline into `lib/index.js`; staged package has zero runtime `dependencies` and no `scripts`.
- **Live test constraints**: never live-test `claude`; `npm test` stays offline; temp `DSH_HOME`/scratch live under `.dev/test-tmp` and are deleted. Non-trivial changes ship with a note in `.agents/notes/implemented/`.

## Documentation rules

- [docs/](docs/) holds present-tense facts — no change-of-state or revision history. History belongs to git and notes.
- [.agents/notes/](.agents/notes/) holds decision records with exact `## Problem`, `## Decision`, `## Alternatives considered`, `## Consequences` sections; numbered alternatives give `Strongest reason:` and `Why rejected:`. No `INDEX.md` — the folder is the status. `CLAUDE.md` symlinks to `AGENTS.md`.
- Budgets enforced by `test/docs-budget.test.ts`: `AGENTS.md` ≤ 550 words, `docs/*.md` ≤ 650, postmortems ≤ 800, notes ≤ 120 lines, each README ≤ 70 lines, skill ≤ 1,100 words.
- Index: [docs/architecture.md](docs/architecture.md) · [docs/adapters.md](docs/adapters.md) · [docs/capabilities.md](docs/capabilities.md) · [docs/prompt-surface.md](docs/prompt-surface.md) · [docs/dsh.md](docs/dsh.md) · [docs/kimi.md](docs/kimi.md) · [docs/qoder.md](docs/qoder.md) · [docs/fleet.md](docs/fleet.md) · [docs/host-plugin.md](docs/host-plugin.md) · [docs/release.md](docs/release.md) · postmortems: [Qoder](docs/postmortem/2026-09-qoder-live-verification.md), [dsh port](docs/postmortem/2026-12-dsh-port-verification.md).
