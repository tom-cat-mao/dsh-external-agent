# Thin tool surface: capability detail delegates to skill and guidance section

## Problem

Tool descriptions, per-slot compare parameter prose, snippets and repeated guideline strings are paid in model context. In upstream pi-external-agent, moving matrix detail out cut the fixed surface dramatically; on dsh we have the same standing cost, plus a distinct constraint: `ctx.tools.include(registry)` sources do not mount per-tool `guidance`, and active tools vary per owner.

## Decision

Keep tool text minimal and move cross-cutting detail to three separate homes:

- **`external_agent_start` description and parameter schemas** — one-line `agent` enum, short parameter descriptions, and pointers to load skill `external-agent` for the full capability matrix, effort ranges and templates. No seven-row matrix table inside tool text.
- **Compare per-slot fields** — point at `external_agent_start` parameter semantics instead of repeating full prose; compare-specific rules (2–8 specs, per-slot `task` override, refusals recorded per slot without aborting others, timeout returning partial answers, never scores or ranks) stay explicit.
- **Shared `promptGuidelines` and `promptSnippet` on `HubToolSpec`** — start/status/stop carry short `promptSnippet` strings; `external_agent_start` carries the cross-tool behavioral guidelines (end turn rather than poll, wait only when needed in-turn, steer is step-boundary, follow-up continues context, verify worker claims).
- **Guidance rendered by `ctx.systemPrompt.section`** — `buildPromptGuidanceText(specs, activeNames)` dedupes `promptGuidelines` by exact string and packs guidelines before snippets under hard caps of 1,900 chars (lazy four parked) and 2,300 chars (lazy four active), appending fixed skill-pointer, notification-envelope and template-directory lines.

Budgets in `test/prompt-surface-budget.test.ts` use one collector (name + description + snippet + guidelines + every parameter description): fixed trio hard budget 3,500 chars (measured ~3,354 on current specs), lazy four soft budget 3,500 (measured ~3,179), total surface ≤8,000 and per-tool description ≤1,000. Raising budgets requires a note explaining what extra characters buy.

## Alternatives considered

1. **Rely on `defineTool` `guidance` field instead of `systemPrompt.section`.** Strongest reason: keeps text on the tool definition object. Why rejected: `ctx.tools.include` sources do not mount per-tool guidance in dsh, so lazy-registered tools would lose guidance silently.
2. **Trim capability table but repeat full guidelines per tool.** Strongest reason: each tool's advice sits right next to it. Why rejected: near-duplicate prose inflates fixed surface and drifts when one copy is edited.
3. **Include `promptSnippet` on all seven tools regardless of activation.** Strongest reason: uniform shape across specs. Why rejected: lazy tools have no snippet role before activation and snippets of inactive tools waste fixed-budget headroom in the shared collector.

## Consequences

Benefit: fixed prompt cost stays roughly constant as adapters gain nuances (new caveats go to the skill and refusals), and guidance adapts to which tools each owner currently has active.

Cost: a session that never loads `external-agent` relies on brief tool descriptions and refusal messages for detailed per-CLI caveats — acceptable by design, mitigated by clear skill-pointer lines in guidance.
