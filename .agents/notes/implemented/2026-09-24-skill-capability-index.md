# Ship capability reference as a dsh skill rather than in tool descriptions

## Problem

Reference facts needed at dispatch time — the 7-agent capability matrix, effort ranges, permission tiers, template precedence and steer/follow-up gates, relay defaults, notify and watchdog semantics — are large. Putting them all in `external_agent_*` descriptions makes every model request pay for them on every turn, including turns that never dispatch. dsh's tool catalog only needs short active schemas plus concise guidance, not a static encyclopedia.

## Decision

Ship `skills/external-agent/SKILL.md` and register it once through `ctx.skills.register` in `src/platform/skills.ts` (called by host `apply`):

- Parse frontmatter with `yaml`: `name: external-agent` and a quoted one-line `description` ≤480 chars in source (registration slices to ≤500 for dsh's default `catalogDescriptionMaxLength`). `content` is the trimmed body without frontmatter, `source: "bundled"`, `path` absolute to `SKILL.md`, and `resourceBase: { kind: "directory", path: skillDir }` so dsh provides the base directory and relative resolution.
- `invocation: { modelInvocable: true, userInvocable: true }` lets the model load the skill via dsh's skill mechanism and users invoke `/external-agent` directly. We do not also mount `skill-filesystem` on `skills/` — one registration is global and clean.
- Body holds the 7-agent matrix (`pi`, `codex`, `claude`, `kimi`, `codebuddy`, `qoder`, `dsh`), effort rules, child `pi` extension flags and child `dsh` triple recursion guard, `.dsh/external-agent/templates` precedence and builtins, steer/follow-up gates (kimi `_meta.steering.supported`, codebuddy `session/steer`, qoder 1.2.6), relay, verify/isolate/board/archive recall, dsh `notify` modes/watchdog and Fleet UI / `/external-agents` / `/external-agent-stats` pointers.
- Total skill body budget ≤1,100 words, verified by `test/skill.test.ts` and `test/prompt-surface-budget.test.ts`. `skills/` ships in staged `files` so staged and packed packages always resolve `SKILL.md`.

## Alternatives considered

1. **Keep capability matrix in tool descriptions.** Strongest reason: zero lookup step and always visible at dispatch. Why rejected: paid on every request of every session — exactly the standing cost lazy activation and skill delegation remove.
2. **Ship reference only as repository `docs/*.md`.** Strongest reason: nothing to register and `docs/adapters.md` already has the matrix. Why rejected: `docs/` is maintainer-only, not shipped in staged package and never surfaced to the model by dsh.
3. **Append full reference text into system prompt section.** Strongest reason: always in context, never needs a skill load. Why rejected: 1,000+ words on every request is worse than tool descriptions; guidance section is capped at 1,900–2,300 chars.
4. **One skill per topic.** Strongest reason: smaller individual reads. Why rejected: every skill's name and description enters catalog metadata, multiplying recurrent cost for one coupled decision ("which agent, mode, effort and template").

## Consequences

Benefit: detailed capability facts cost prompt tokens only in sessions that actually load the skill, while remaining reachable to both model and human.

Cost: matrix facts exist in `ADAPTERS`, `docs/adapters.md` and `SKILL.md`, so keeping all three in sync is a maintained contract (checked by review and skill keyword tests rather than generated code).
