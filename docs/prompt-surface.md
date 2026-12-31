# Prompt surface

What text enters model requests, when it enters, and how budgets pin it on dsh.

## Three layers

1. **Active tool definitions** — `name`, `description`, parameter schema descriptions, and dsh's schema-to-wire projection for whichever `external_agent_*` tools are active for that owner. The fixed trio `external_agent_start`, `external_agent_status`, `external_agent_stop` is active from session start; the lazy four are active only after activation (below). `test/prompt-surface-budget.test.ts` measures pi-style surface characters (`name` + `description` + `promptSnippet` + `promptGuidelines` + every parameter `description`) from `getToolSpecs()`.
2. **System prompt guidance section and skill catalog entry** — `ctx.systemPrompt.section` registers `tool:external-agent` (`interpolate: false`, order from `getSectionOrder('TOOL_SUBAGENT')` fallback 2800), whose `text(context)` builds `buildPromptGuidanceText(specs, activeNames)` per agent. It packs deduplicated `promptGuidelines` from active tools first, then `promptSnippet` lines, then fixed tail lines (skill pointer, `<system-reminder>` notification envelope warning, template directory paths, plus a lazy-activation hint while the lazy four are parked). Caps: **1,900 chars** with lazy four parked, **2,300 chars** with lazy four active.
3. **On-demand skill body and runtime refusals** — `skills/external-agent/SKILL.md` is registered with `ctx.skills.register`; only its catalog metadata (name + description ≤ 480 chars in frontmatter, truncated to ≤500 on registration for dsh's default catalog cap) sits in prompt listings until the model loads the skill or a user invokes `/external-agent`. Runtime refusals and receipts name exact unsupported modes/efforts/version gates only when a call happens.

## Per-owner lazy activation

Lazy parking is per owner (`String(agent.id)`), never a global host toggle that would strip tools from other sessions:

- `AgentToolRegistry` (from `@deepseek-ai/dsh-tools/pipeline`) holds all seven `defineTool` definitions and is mounted with `ctx.tools.include(registry)` so all seven remain registered in the host tool source. Per-owner active sets apply through `registry.set(agent, names)` on live agents.
- With `config.lazyTools` true (default volatile value), a session's initial active set is `ALWAYS_ON_TOOL_NAMES` (`start`, `status`, `stop`) union any `external_agent_*` names already present in `session.requestHeader()` (restoring tools for resumed/forked sessions whose history already advertised them).
- Activation is additive: `toolListHooks.forOwner(ownerId)` exposes `getActiveTools`/`setActiveTools` to hub `registry.ts`. The first dispatch that passes validation (`recordDispatch`) adds `LAZY_TOOL_NAMES` (`wait`, `compare`, `steer`, `follow_up`) to that owner's active list and updates `AgentToolRegistry` for its live `Agent`. Validation refusals and pre-dispatch adapter refusals return before activation. Compare batches that dispatch at least one slot activate like `start`.
- Activation state survives within the owner's map for plugin lifetime; `setOwnerLazyParking(ownerId, true)` in the hub keeps registry bookkeeping aligned. Changing the `lazyTools` volatile setting emits `loader/volatile-update`; the controller reconciles `setOwnerLazyParking` for all known owners and immediately activates all seven for tracked owners when `lazyTools` turns false.
- Context cost note: dsh tool guidance rides `ctx.systemPrompt.section` rather than `defineTool` `guidance` because `tools.include` sources do not mount per-tool guidance; `promptGuidance` strings on `HubToolSpec` feed both the budget test collector and the guidance builder.

## Budgets

`test/prompt-surface-budget.test.ts` asserts, when `getToolSpecs()` returns the seven specs (it tolerates the Phase 0 empty stub in partial worktrees):
- exact names and order match `EXTERNAL_AGENT_TOOL_NAMES` from `src/ui-types.ts`, and `promptSnippet` is non-empty on the three always-on tools while `external_agent_start` carries non-empty `promptGuidelines`;
- fixed surface total ≤ **3,500** chars (hard budget); per-tool `description` ≤ 1,000 chars; combined seven-tool surface ≤ 8,000 chars;
- lazy layer total measured against a **3,500**-char soft budget, reported via `t.diagnostic` with a `SOFT BUDGET CROSSED` warning without failing the gate (only dispatched sessions pay it);
- SKILL.md total word budget ≤ 1,100 words and frontmatter description ≤ 480 chars;
- `buildPromptGuidanceText` lazy text ≤ 1,900 chars and full text ≤ 2,300 chars when `src/platform/prompt-guidance.ts` is present.

Current C1 measurements are roughly 3,354 chars fixed and 3,179 chars lazy. Raising a budget requires a decision note in `.agents/notes/implemented/` explaining what the extra characters buy.

Human UI surfaces (Fleet tab, tool cards, `/external-agents`, `/fleet`) add zero model prompt text; the model's fleet view rides `external_agent_status`. Details: [fleet.md](fleet.md), [host-plugin.md](host-plugin.md).
