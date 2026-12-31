import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { getToolSpecs } from "../src/hub/tools.ts";
import { ALWAYS_ON_TOOL_NAMES, EXTERNAL_AGENT_TOOL_NAMES, LAZY_TOOL_NAMES } from "../src/ui-types.ts";
import type { HubToolSpec } from "../src/hub/host-types.ts";

// Layers, matching pi-external-agent's prompt-surface-budget test:
//   - Fixed layer: start, status, stop (active on every session that enables plugin tools).
//   - Lazy layer: wait, compare, steer, follow_up (activated additively per owner).
// In partial worktrees where C1's tools.ts is still the scaffold stub returning [],
// the spec-dependent gates record a diagnostic instead of failing; on integrated
// main specs.length === 7 and every budget below is strict.

const FIXED_SURFACE_BUDGET_CHARS = 3_500;
const LAZY_SURFACE_SOFT_BUDGET_CHARS = 3_500;
const TOTAL_SURFACE_BUDGET_CHARS = 8_000;
const MAX_TOOL_DESCRIPTION_CHARS = 1_000;
const MAX_PARAM_DESCRIPTION_CHARS = 2_000;
const SKILL_DESCRIPTION_BUDGET_CHARS = 480;
const SKILL_WORD_BUDGET = 1_100;
const LAZY_GUIDANCE_BUDGET = 1_900;
const FULL_GUIDANCE_BUDGET = 2_300;

function collectDescriptions(value: unknown, sink: string[]): void {
	if (!value || typeof value !== "object") return;
	if (Array.isArray(value)) {
		for (const item of value) collectDescriptions(item, sink);
		return;
	}
	for (const [key, entry] of Object.entries(value)) {
		if (key === "description" && typeof entry === "string") sink.push(entry);
		else collectDescriptions(entry, sink);
	}
}

function surfaceChars(tool: HubToolSpec): number {
	let total = (tool.name ?? "").length + (tool.description ?? "").length + (tool.promptSnippet ?? "").length;
	for (const guideline of tool.promptGuidelines ?? []) total += guideline.length;
	const descriptions: string[] = [];
	collectDescriptions(tool.parameters, descriptions);
	for (const description of descriptions) total += description.length;
	return total;
}

test("fixed prompt surface stays within budget; lazy layer and SKILL.md are budgeted", (t) => {
	const specs = getToolSpecs();
	assert.ok(specs.length === 0 || specs.length === 7, `getToolSpecs() must return 0 (stub) or 7 specs, got ${specs.length}`);

	const skillRaw = readFileSync(new URL("../skills/external-agent/SKILL.md", import.meta.url), "utf8");
	const skillWords = skillRaw.split(/\s+/).filter(Boolean).length;
	const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillRaw);
	assert.ok(fmMatch, "SKILL.md must have frontmatter");
	const fm = parseYaml(fmMatch[1]) as { description?: unknown };
	const description = typeof fm.description === "string" ? fm.description : "";
	assert.ok(description.trim().length > 0);
	assert.ok(description.length <= SKILL_DESCRIPTION_BUDGET_CHARS, `SKILL description ${description.length} > ${SKILL_DESCRIPTION_BUDGET_CHARS}`);
	assert.ok(skillWords <= SKILL_WORD_BUDGET, `SKILL.md ${skillWords} words exceeds ${SKILL_WORD_BUDGET}-word budget`);
	t.diagnostic(`SKILL.md ${skillWords} / ${SKILL_WORD_BUDGET} words, description ${description.length} / ${SKILL_DESCRIPTION_BUDGET_CHARS} chars`);

	if (specs.length === 0) {
		t.diagnostic("getToolSpecs() returned scaffold [] in partial worktree; full 7-tool budgets run on integrated main");
		return;
	}

	const expectedNames = [...EXTERNAL_AGENT_TOOL_NAMES];
	assert.deepEqual(specs.map((s) => s.name), expectedNames);

	const lazyNames = new Set<string>(LAZY_TOOL_NAMES);
	const entries = specs.map((tool) => [tool.name, tool] as const).sort(([a], [b]) => a.localeCompare(b));
	const fixed = entries.filter(([name]) => !lazyNames.has(name));
	const lazy = entries.filter(([name]) => lazyNames.has(name));
	assert.deepEqual(fixed.map(([n]) => n).sort(), [...ALWAYS_ON_TOOL_NAMES].sort());
	assert.equal(lazy.length, LAZY_TOOL_NAMES.length);

	const rows = (list: ReadonlyArray<readonly [string, HubToolSpec]>): Array<[string, number]> =>
		list.map(([name, tool]) => [name, surfaceChars(tool)]);
	const sum = (list: Array<[string, number]>): number => list.reduce((total, [, chars]) => total + chars, 0);
	const describe = (list: Array<[string, number]>): string => list.map(([name, chars]) => `${name}: ${chars}`).join("\n");

	const fixedRows = rows(fixed);
	const lazyRows = rows(lazy);
	const fixedTotal = sum(fixedRows);
	const lazyTotal = sum(lazyRows);
	t.diagnostic(`fixed layer ${fixedTotal} chars (hard budget ${FIXED_SURFACE_BUDGET_CHARS})\n${describe(fixedRows)}`);
	t.diagnostic(`lazy layer ${lazyTotal} chars (soft budget ${LAZY_SURFACE_SOFT_BUDGET_CHARS})\n${describe(lazyRows)}`);
	if (lazyTotal > LAZY_SURFACE_SOFT_BUDGET_CHARS) {
		t.diagnostic(`SOFT BUDGET CROSSED: lazy layer exceeds ${LAZY_SURFACE_SOFT_BUDGET_CHARS} by ${lazyTotal - LAZY_SURFACE_SOFT_BUDGET_CHARS} chars.`);
	}

	for (const tool of specs) {
		assert.ok(tool.description.trim().length > 0, `${tool.name} description must be non-empty`);
		assert.ok(
			tool.description.length <= MAX_TOOL_DESCRIPTION_CHARS,
			`${tool.name} description ${tool.description.length} chars exceeds ${MAX_TOOL_DESCRIPTION_CHARS}`,
		);
		const paramDescs: string[] = [];
		collectDescriptions(tool.parameters, paramDescs);
		const paramChars = paramDescs.reduce((acc, s) => acc + s.length, 0);
		assert.ok(paramChars <= MAX_PARAM_DESCRIPTION_CHARS, `${tool.name} parameter descriptions ${paramChars} > ${MAX_PARAM_DESCRIPTION_CHARS}`);
		if (ALWAYS_ON_TOOL_NAMES.includes(tool.name as (typeof ALWAYS_ON_TOOL_NAMES)[number])) {
			assert.ok((tool.promptSnippet ?? "").trim().length > 0, `${tool.name} must carry a promptSnippet`);
		}
	}
	// pi carried promptGuidelines on start plus the four lazy session tools.
	for (const name of ["external_agent_start", "external_agent_wait", "external_agent_compare", "external_agent_steer", "external_agent_follow_up"]) {
		const tool = specs.find((s) => s.name === name);
		assert.ok(tool && Array.isArray(tool.promptGuidelines) && tool.promptGuidelines.length > 0, `${name} must have non-empty promptGuidelines`);
	}

	assert.ok(
		fixedTotal <= FIXED_SURFACE_BUDGET_CHARS,
		`fixed prompt surface ${fixedTotal} exceeds budget ${FIXED_SURFACE_BUDGET_CHARS}\n${describe(fixedRows)}`,
	);
	const totalChars = fixedTotal + lazyTotal;
	assert.ok(totalChars <= TOTAL_SURFACE_BUDGET_CHARS, `total prompt surface ${totalChars} exceeds ${TOTAL_SURFACE_BUDGET_CHARS}`);
});

test("system prompt guidance text respects lazy and full character caps when module is present", async (t) => {
	const modPath: string = "../src/platform/prompt-guidance.ts";
	let mod: { buildPromptGuidanceText?: (specs: readonly HubToolSpec[], active: readonly string[]) => string } | undefined;
	try {
		mod = await import(modPath);
	} catch {
		t.diagnostic("src/platform/prompt-guidance.ts not present in partial worktree; skipping guidance check");
		return;
	}
	assert.ok(mod && typeof mod.buildPromptGuidanceText === "function");
	const build = mod.buildPromptGuidanceText;
	const specs = getToolSpecs();
	const lazyText = build(specs, [...ALWAYS_ON_TOOL_NAMES]);
	const fullText = build(specs, [...EXTERNAL_AGENT_TOOL_NAMES]);
	assert.ok(lazyText.trim().length > 0, "lazy guidance must be non-empty");
	assert.ok(fullText.trim().length > 0, "full guidance must be non-empty");
	assert.ok(lazyText.length <= LAZY_GUIDANCE_BUDGET, `lazy guidance ${lazyText.length} > ${LAZY_GUIDANCE_BUDGET}`);
	assert.ok(fullText.length <= FULL_GUIDANCE_BUDGET, `full guidance ${fullText.length} > ${FULL_GUIDANCE_BUDGET}`);
});
