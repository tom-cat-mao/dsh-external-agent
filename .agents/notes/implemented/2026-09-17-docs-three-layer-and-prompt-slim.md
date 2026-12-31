# Three-layer docs and prompt slim

## Problem

Tool descriptions and guidelines injected into agent sessions had grown enormous in upstream pi-external-agent, with each rule repeated across several tools. The README mixed current facts and decision history, and there was no single enforced rulebook or decision-record home. Ported to dsh, the same drift risk applies to tool schemas, system prompt guidance, skills and maintainer docs.

## Decision

Adopt a three-layer documentation model:

- Root `AGENTS.md` — thin rulebook with four fixed H2 sections (`Layout`, `Commands`, `Invariants`, `Documentation rules`), ≤550 words, linking detail rather than restating it. `CLAUDE.md` symlinks to it.
- `docs/` and `README*` — present-tense facts about the current system with hard word/line budgets (`docs/*.md` ≤650, postmortems ≤800, READMEs ≤70 lines) enforced by `test/docs-budget.test.ts`.
- `.agents/notes/` — decision records holding rationale and rejected alternatives with fixed four-section structure and ≤120 lines each, no `INDEX.md`.

Model-facing text is slimmed to one home per rule: active tool descriptions for per-call shape, a budgeted `ctx.systemPrompt.section` guidance block, and an on-demand `external-agent` skill for the matrix, with runtime refusals carrying exact unsupported combinations.

## Alternatives considered

1. **Keep appending rules to tool descriptions.** Strongest reason: zero tooling cost and rules sit next to the tool they govern. Why rejected: repetition degrades instruction-following and is paid in context on every request.
2. **Put runtime rules only in `docs/` markdown files.** Strongest reason: prose gets one home and prompt surface stays minimal. Why rejected: installed dsh plugin users do not have the repository `docs/` tree on disk in their project, and the model is never told to read it — only registered skills and prompt sections reliably reach it.
3. **One tool per CLI to shorten individual descriptions.** Strongest reason: each schema is narrow and specific. Why rejected: multiplies standing surface; already rejected in [2026-08-17-single-tool-surface.md](2026-08-17-single-tool-surface.md).

## Consequences

Benefit: every rule has one discoverable home, doc budgets turn doc rot into a test failure, and history lives in notes instead of polluting present-tense contracts.

Cost: doc edits must fit word/line budgets and keep `AGENTS.md` links valid; detail excluded from docs and prompt text must be encoded in runtime refusal/receipt messages and the skill.
