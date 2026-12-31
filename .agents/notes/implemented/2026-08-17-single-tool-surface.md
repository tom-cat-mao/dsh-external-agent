# One tool surface, not one tool per CLI

## Problem

Seven target agents times N capabilities would become a large tool family (`start_codex`, `steer_kimi`, …) if each CLI got its own tools. Active tool descriptions are paid in context on every model request of the session that has them enabled, whether or not a given CLI is used.

## Decision

Keep one small tool set of seven tools with an `agent` enum parameter (`external_agent_start`, `external_agent_status`, `external_agent_wait`, `external_agent_compare`, `external_agent_steer`, `external_agent_follow_up`, `external_agent_stop`). Per-agent differences are carried by the enum description, `steerNote`/description pointers to the `external-agent` skill, and dispatch receipts rather than separate per-CLI schemas. All seven definitions live permanently in one `AgentToolRegistry` mounted via `ctx.tools.include`, while per-owner active lists decide which schemas a session actually sees.

## Alternatives considered

1. **One tool per CLI.** Strongest reason: a per-CLI tool describes exactly that CLI's flags, tiers and quirks without generalization, so the model reads only the relevant schema. Why rejected: prompt bloat — multiplying schemas by seven costs context on every request for sessions that never touch an external agent.
2. **Dynamic registration only for installed CLIs.** Strongest reason: only installed CLIs would advertise tools, so the surface adapts to the machine and no unusable agent is offered. Why rejected: cache-hostile and non-deterministic — probing `PATH` changes the tool list across machines and restarts and makes refusals for uninstalled CLIs disappear instead of explaining themselves.
3. **Park the lazy four by unregistering tools mid-session.** Strongest reason: removes their definitions from the registry entirely. Why rejected: dsh tool source lists and cached tool inventories expect stable registration; per-owner active sets (`AgentToolRegistry.set` + `toolListHooks`) park additively without churning registrations.

## Consequences

Benefit: schema definitions and per-agent quirks stay centralized, and context cost per session scales only with active tools rather than installed CLIs or capability count.

Cost: shared parameters (`mode`, `effort`, `task`) carry general descriptions and per-CLI caveats live in the skill and runtime refusals; `HubToolSpec` conversion to dsh `ParameterSchemaSpec` must be maintained in one place.
