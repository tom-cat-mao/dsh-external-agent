# dsh port verification — December 2026

Honest scope of automated verification for `dsh-external-agent` porting `pi-external-agent` onto DeepSeek Harness `0.4.0-rc.2`. This postmortem records what offline suites and real-dsh offline boot checks prove, and what they do not.

## What happened

- **Offline unit and protocol suites (`npm test`)** — run on Node native TypeScript type stripping with zero live model calls. Covered areas: adapter argv/mode/effort matrices and pi extension rules, persistent protocol drivers (pi RPC, codex app-server, ACP dialects for kimi/codebuddy/dsh, stream-json for claude/qoder) against scripted fake CLIs or fake spawn, readonly permission mechanics including `hooks/codebuddy-readonly.js` heuristics, answer archive and byte paging, five templates and `{{TASK}}` contract, meter and model resolution, owner-scoped hub rules, notification bridge delivery (`steer`/`followUp`/`nextTurn` and `<system-reminder>` envelope escaping), per-owner `AgentToolRegistry` lazy activation, prompt guidance caps, fleet snapshot/action service and HTTP/SSE handlers, Web client pure store/format logic and client bundle wrapper, documentation/note budgets, workflow YAML contracts and staged-package staging. Suites spawn only offline fake binaries and delete all temp directories under `.dev/test-tmp` in `finally`/`afterEach`.
- **Real `dsh 0.4.0-rc.2` offline checks in smoke** — with a temporary `DSH_HOME` inside `.dev/test-tmp/c5-smoke-*` (never real `~/.dsh`, zero copied credentials, no LLM prompt):
  - `dsh --profile ea-smoke --from-default-profile acp --dump-config` initializes an isolated profile (exit 0).
  - `dsh plugin --profile ea-smoke add --offline link:<stagedDir>` writes a `link:` dep and appends `"dsh-external-agent"` to `dsh.profile.bundles` offline (exit 0).
  - `dsh --profile ea-smoke --dump-config` has `- id: external-agent` enabled, and with `--patch` (`- id: external-agent\n  disabled: true`) carries `disabled: true`, proving non-insert patch-by-id composition on `0.4.0-rc.2`.
  - Real `dsh --profile ea-smoke` ACP `initialize` + `session/new` return `sessionId` and `configOptions` offline, proving bundles load in real dsh without inference. Child is killed/reaped in `finally` before temp cleanup.
- **Manual install preflight checks on `dsh 0.4.0-rc.2`** — `dsh plugin --profile <p> add` verified offline with directory path (saved as `link:`), explicit `link:<dir>` (exit 0) and local `.tgz` path (saved as `file:` tarball, exit 0; post-install peer warnings on bare minimal profiles are non-fatal). Source inspection of `plugin-manager/src/operations.ts` confirmed `namedSpecManifest` preflights `<dir>/package.json` for `path` specs before pnpm and returns `undefined` for `.tgz` specs, leaving tarballs to pnpm install plus post-install compatibility check.
- **Bundle smoke checks** — staged layout/manifest validation, host bundle `apply` against mock Cordis context (7 tools via register or include `getAll()`, skill `resourceBase`, commands, prompt section, HTTP 400/200/SSE snapshot, clean teardown, child guard registering nothing), client bundle `node:vm` `__ModuleLoader__` check restricted to 12 `PLATFORM_MODULES`, and `npm pack` tarball content checks run offline.

## Unverified

- **Live Claude Code and live Codex model runs — deliberately not tested** per user environment constraints (real `claude` and real `codex` inference are forbidden in this environment). Only offline protocol/adapter tests with fake binaries or stubbed spawn verify them. Nothing in docs or READMEs claims live `claude` or `codex` passes.
- **Live `kimi`, `codebuddy` and `qoder` model runs** — not executed in this verification environment. Tier enforcement, steering frames and version/capability gates for them are verified by offline protocol tests only (see [../kimi.md](../kimi.md), [../qoder.md](../qoder.md) and [2026-09-qoder-live-verification.md](2026-09-qoder-live-verification.md)).
- **Live child `dsh` LLM turn** — ACP handshake and anti-recursion composition are verified offline; a prompted child model turn needs working credentials/endpoint in temp `DSH_HOME` and is outside the offline baseline. Offline anti-recursion proof covers the `disabled: true` row, child `DSH_EXTERNAL_AGENT_CHILD=1` env and host `apply` early return.
- **Long-horizon behavior under real multi-session load** — cross-session owner isolation is unit-tested with synthetic ownerIds; hour-long concurrent real host sessions with many simultaneous child processes and HMR reload churn are not covered by offline smoke.
- **Windows platform specifics** — macOS/Linux process signal and `git worktree` behavior is exercised; CI runs on `ubuntu-latest` and Windows is not a release target.

Offline suites and real-dsh offline boot checks form the automated baseline; interactive browser checks and live pi dispatches are recorded separately from this repository's offline test contract.

## What the implementation rests on

- **Documented dsh host APIs** at `0.4.0-rc.2` verified against shipped `.d.ts` types: named Cordis plugin exports with Schemastery `.volatile()` `Config`, `defineTool` parameter/output DSL, `AgentToolRegistry` + `ctx.tools.include`, `ctx.skills.register` with `resourceBase`, `ctx.systemPrompt.section`, `ctx.commands.register`, `ctx.connection.fetch.register` under `/api` owner-auth, and `Agent.steer`/`followup` + `agent/pre-step` waterfall.
- **Honest mechanical enforcement points** — permission tiers are bound by child harness sandbox/CLI flags and driver `session/request_permission`/`can_use_tool` replies, with fail-closed anchor probes and triple child-dsh recursion guard rather than prompt promises.
- **Deterministic offline verification gates** — `tsc --noEmit`, `node --test` suites that require no network or credentials, and staged-package smoke including `npm pack` tarball contents so releases cannot omit `skills/`, `templates/`, `hooks/` or `locale/`.
- **Explicit status reporting** — receipts and refusals report what target CLIs were asked and answered; live verification claims are gated on recorded runs rather than inferred from unit-test greens.
