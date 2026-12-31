# Child dsh triple recursion guard and dedicated patch filename

## Problem

When `agent: "dsh"` delegates to a child `dsh` process on the same machine (or same user home), that child loads the same `web`/`acp` profile bundle list. If our plugin loads in the child too, it registers `external_agent_*` tools inside the child and exposes the model there the ability to spawn grandchild `dsh` processes — unbounded recursion, nested permission overlays and duplicated watchdog timers. A separate concern: upstream `pi-external-agent` already writes `cordis.patch.pi-external-agent.yml` in `~/.dsh`; reusing that filename would let a child of one plugin clobber the other's overlay.

## Decision

Combine three independent layers, all scoped to `dsh` children:

1. **Last `--patch` overlay disabling the bundle row**: `src/dsh-launch.ts` writes `cordis.patch.dsh-external-agent.yml` inside resolved dsh home (`<DSH_HOME>` override handled consistently with probe/home rules, default `~/.dsh`) containing both the permission preset item and a non-insert item:
   ```yaml
   - id: external-agent
     disabled: true
   ```
   (`id` first, `disabled: true`, no `name` and no `insert` — non-insert patch-by-id sets `disabled` on matching row whether at root or inside a `group`). Passed as the final `--patch` so it lands after bundle, profile, home and user patches; non-insert patches address existing rows rather than inserting duplicates. If a profile lacks our row, dsh warns and skips harmlessly rather than failing composition.
2. **Per-child `DSH_EXTERNAL_AGENT_CHILD=1` env**: merged into child spawn `env` only for `dsh` child launches (`extraEnv` over `process.env` in driver spawn) — never assigned onto host global `process.env`, so host tools and non-dsh children are unaffected.
3. **Host `apply` early return**: first check in `src/index.ts` `apply` is `if (process.env.DSH_EXTERNAL_AGENT_CHILD === "1") return;` (plus optional `DSH_CHILD_DISABLE_EXTERNAL_AGENT` check) before registering tools, skills, commands, listeners, timers or HTTP routes.

Child `pi` has its own parallel protection (`--no-extensions` default) and neither touches global host env. Smoke tests both active and `disabled: true` `--dump-config` compositions on real `dsh` offline.

## Alternatives considered

1. **Env guard alone (no patch disable).** Strongest reason: one line in `apply` and env map, no YAML overlay to maintain. Why rejected: relies solely on env propagation surviving wrappers/profiles — if a profile launch strips env or loads plugins before checking, plugin loads; patch disable stops Cordis from mounting the row's code at all.
2. **Patch disable alone without env guard.** Strongest reason: declarative and visible in `--dump-config`. Why rejected: non-insert patch-by-id skips with a warning if row id ever changes or profile nests differently; env+`apply` guard still neutralizes execution.
3. **Run child `dsh` on a separate dedicated `DSH_HOME` lacking the plugin.** Strongest reason: physical separation guarantees no self-plugin. Why rejected: loses user's credentials, model config and profiles — defeats shared-home design and breaks fuzzy model resolution against user setup.

## Consequences

Benefit: even if any single layer fails or is reordered, child `dsh` still cannot run `external_agent_*` tools; user's `pi-external-agent` overlay file and settings remain untouched and uncollided.

Cost: `dsh-launch.ts` must write and atomically refresh the overlay in the real dsh home (user-level runtime state, never in tests which use isolated `DSH_HOME` or explicit `homeDir`), and probe memoization must include overlay content/path.
