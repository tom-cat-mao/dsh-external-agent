# Child dsh target

Contract for delegating to a child DeepSeek Harness CLI (`agent: "dsh"`) from a host running this plugin. Child launch lives in `src/dsh-launch.ts` and `src/adapters.ts`; plugin-as-host packaging is separate ([host-plugin.md](host-plugin.md)). Protocol and live child model turns verified on `dsh 0.4.0-rc.2`; offline typecheck/unit-test/build baseline also verified on `@deepseek-ai/dsh-*` `0.4.1-alpha.1` devDeps.

## Transport and shared home

Child `dsh` runs ACP (`dsh --profile acp` with `--patch` overlays) via `AcpDriver`. The headless one-shot adapter exists for `Adapter` shape and unit tests; production tools never select it while the ACP driver exists, so headless-only flags are outside the contract.

Child uses the user's shared `~/.dsh` (profiles, plugins, credentials, sessions). Ambient `DSH_HOME` is stripped/tombstoned for child and probe so all resolve one home. Child `dsh` spawns receive `DSH_TELEMETRY_DISABLED: "1"`.

## Permission overlay and anchor

Spawn passes `--patch ~/.dsh/cordis.patch.dsh-external-agent.yml` last among `--patch` flags (layer order base → profile → home → user → CLI `--patch`). Patches replace config rather than deep-merge, so the file holds:

1. `id: permission` full presets restated with `defaultPreset: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'`; `sandbox-policy` and `approval` read the same env.
2. Non-insert `{ id: external-agent, disabled: true }` (no `name`/`insert`) disabling this plugin row.

`DSH_PERMISSION_MODE` = `read-only`/`workspace-write`/`danger-full-access`. Overlay writes are atomic and replace symlinks rather than follow them.

Offline `dsh --profile <profile> --patch <overlay> --dump-config` anchor checks composed `permission` row/presets and `defaultPreset` reading `DSH_PERMISSION_MODE`. Memoized per profile/overlay/binary; unavailable probes re-probe next dispatch. Any finding refuses `readonly`/`write` but only warns on `yolo`. Driver rejects ACP permission escalations in readonly/write. Child sessions land in shared session store; plugins installed only in `web` need `dsh plugin --profile acp add` for `acp` profile runs.

## Triple anti-recursion guard

Child `dsh` must not gain its own `external_agent_*` tools:
1. **Patch**: `{ id: external-agent, disabled: true }` in the last `--patch` file, after profile and home layers.
2. **Per-child env**: child spawn `env` sets `DSH_EXTERNAL_AGENT_CHILD: "1"`. It is merged into the child's env object only — host `process.env` is never mutated and non-dsh children never receive it.
3. **Host `apply` guard**: `apply` returns before any registration when `process.env.DSH_EXTERNAL_AGENT_CHILD === "1"` (or `DSH_CHILD_DISABLE_EXTERNAL_AGENT === "1"`).

Smoke checks `--dump-config` with `- id: external-agent\n  disabled: true` to prove row disable composition.

## Model and effort resolution

`session/new` `configOptions` advertises `model` and `reasoning_effort`. `model` accepts exact `choice.value`, unique model/`provider/model` name, or unique case-insensitive/tail/fuzzy match; only advertised values are sent, and ambiguous/unknown fails `start()` with candidates pre-prompt. Model is set first; returned `configOptions` govern effort via exact-first `dshEffortCandidates`:
- `off` → `off`, `none`, `disabled` (never `""`, which is provider default and can think)
- `minimal` → `minimal`, `low`; `low` → `low`; `medium` → `medium`, `high`; `high` → `high`
- `xhigh` → `xhigh`, `max`; `max` → `max`

DeepSeek native models advertise `off`/`low`/`high`/`max` (`minimal`→`low`, `medium`→`high`, `xhigh`→`max`), while pi-ai routes may advertise `minimal`/`medium`/`xhigh` directly. After `session/set_config_option`, driver requires `{ configOptions }` response and matching `currentValue`. Unadvertised effort (e.g. `off` absent on always-thinking models) fails before any prompt naming advertised options.

## Steering, idle reclaim and compaction

ACP permits one in-flight prompt per session and dsh advertises no steer method: steer refuses immediately with no RPC; follow-up after settle continues the same ACP session. Sessions idle past 30 minutes (`IDLE_REAP_MS`) are reclaimed by the hub.

Context tokens/window come from ACP usage updates and are never faked. Child `dsh` compaction is internal to child dsh: ACP emits no `compaction_start`/`end` driver events (`isCompacting` is a `pi-rpc` signal), so compaction looks like ordinary quiet to the watchdog until events resume; no wall-clock timer interrupts it.

## Verification boundary

Offline checks cover overlay `--dump-config` composition, disable overlay, anchor refusal logic and ACP `initialize` + `session/new` handshakes with zero model prompts; `npm test` and `npm run smoke -- --no-real-dsh` pass on `@deepseek-ai/dsh-*` `0.4.1-alpha.1` devDeps within `engines.dsh` `>=0.4.0-rc.2 <0.5.0`. Live child `dsh` LLM turns were verified on `dsh 0.4.0-rc.2`; new live runs require working model credentials/endpoints in the runtime dsh home and sit outside `npm test`.
