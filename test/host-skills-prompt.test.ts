import * as path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import type { SkillRegistration } from "@deepseek-ai/dsh-skill";
import {
	defaultSkillPath,
	parseSkillMarkdown,
	registerExternalSkill,
} from "../src/platform/skills.ts";
import {
	LAZY_GUIDANCE_BUDGET,
	FULL_GUIDANCE_BUDGET,
	PROMPT_SECTION_NAME,
	buildPromptGuidanceText,
	registerPromptGuidance,
} from "../src/platform/prompt-guidance.ts";
import type { HubToolSpec } from "../src/hub/host-types.ts";
import { ALWAYS_ON_TOOL_NAMES, EXTERNAL_AGENT_TOOL_NAMES, LAZY_TOOL_NAMES } from "../src/ui-types.ts";

const TMP_BASE = path.join(process.cwd(), ".dev", "test-tmp");

function withTempDir<T>(fn: (dir: string) => T): T {
	mkdirSync(TMP_BASE, { recursive: true });
	const dir = mkdtempSync(join(TMP_BASE, "c3-skill-"));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function makeSpecs(): HubToolSpec[] {
	const gEnd = "Default: after dispatching tasks whose results you do not need now, end your turn — completion and stall notifications re-invoke you. Never sleep-poll.";
	const gWait = "Use external_agent_wait only when the result is needed in this turn.";
	const gSteer = "Prefer external_agent_steer to correct a running task's approach; it lands at the next step boundary.";
	const gFollow = "external_agent_follow_up continues the same session instead of re-dispatching work already done.";
	return [
		{
			name: "external_agent_start",
			description: "Start external agent",
			parameters: {},
			promptSnippet: "Dispatch a task to an external agent CLI",
			promptGuidelines: [gEnd, gWait, gSteer, gFollow],
			execute: () => ({ content: [] }),
		},
		{
			name: "external_agent_status",
			description: "Status",
			parameters: {},
			promptSnippet: "Check external agent tasks and answers",
			execute: () => ({ content: [] }),
		},
		{
			name: "external_agent_wait",
			description: "Wait",
			parameters: {},
			promptSnippet: "LAZY_ONLY_SNIPPET_WAIT wait for external agent tasks",
			promptGuidelines: [gWait],
			execute: () => ({ content: [] }),
		},
		{
			name: "external_agent_compare",
			description: "Compare",
			parameters: {},
			promptSnippet: "LAZY_ONLY_SNIPPET_COMPARE compare candidates",
			execute: () => ({ content: [] }),
		},
		{
			name: "external_agent_steer",
			description: "Steer",
			parameters: {},
			promptSnippet: "LAZY_ONLY_SNIPPET_STEER steer a running task",
			promptGuidelines: [gSteer],
			execute: () => ({ content: [] }),
		},
		{
			name: "external_agent_follow_up",
			description: "Follow up",
			parameters: {},
			promptSnippet: "LAZY_ONLY_SNIPPET_FOLLOW follow up",
			promptGuidelines: [gFollow],
			execute: () => ({ content: [] }),
		},
		{
			name: "external_agent_stop",
			description: "Stop",
			parameters: {},
			promptSnippet: "Stop a background external agent task",
			execute: () => ({ content: [] }),
		},
	];
}

test("parseSkillMarkdown extracts frontmatter name/description and trimmed body", () => {
	const raw = "---\nname: external-agent\ndescription: \"Run external agents: start and steer.\"\n---\n\n# Body\n\nHello world.\n";
	const parsed = parseSkillMarkdown(raw);
	assert.equal(parsed.name, "external-agent");
	assert.equal(parsed.description, "Run external agents: start and steer.");
	assert.equal(parsed.body, "# Body\n\nHello world.");

	const noFm = parseSkillMarkdown("# Just body");
	assert.equal(noFm.name, "external-agent");
	assert.ok(noFm.description.length > 10 && noFm.description.length <= 500);
	assert.equal(noFm.body, "# Just body");
});

test("registerExternalSkill registers parsed skill with directory resourceBase and disposer works", () => {
	withTempDir((dir) => {
		const skillFile = join(dir, "SKILL.md");
		writeFileSync(
			skillFile,
			"---\nname: external-agent\ndescription: Bundled external agent guide\n---\nUse the seven tools.\n",
			"utf8",
		);
		const registered: SkillRegistration[] = [];
		let unregCalled = 0;
		const ctx = {
			skills: {
				register(reg: SkillRegistration) {
					registered.push(reg);
					return () => {
						unregCalled++;
					};
				},
			},
			logger: { warn() {} },
		} as unknown as Context;

		const dispose = registerExternalSkill(ctx, skillFile);
		assert.equal(registered.length, 1);
		const reg = registered[0];
		assert.equal(reg.name, "external-agent");
		assert.equal(reg.description, "Bundled external agent guide");
		assert.equal(reg.content, "Use the seven tools.");
		assert.equal(reg.path, skillFile);
		assert.equal(reg.source, "bundled");
		assert.deepEqual(reg.resourceBase, { kind: "directory", path: dir });
		assert.deepEqual(reg.invocation, { modelInvocable: true, userInvocable: true });
		dispose();
		assert.equal(unregCalled, 1);
	});
});

test("registerExternalSkill warns and skips gracefully when SKILL.md is absent", () => {
	withTempDir((dir) => {
		const missing = join(dir, "does-not-exist", "SKILL.md");
		let regCount = 0;
		const warnings: string[] = [];
		const ctx = {
			skills: {
				register() {
					regCount++;
					return () => {};
				},
			},
		} as unknown as Context;
		const dispose = registerExternalSkill(ctx, { skillFile: missing, warn: (m) => warnings.push(m) });
		assert.equal(regCount, 0);
		assert.equal(warnings.length, 1);
		assert.ok(warnings[0].includes("SKILL.md not found"));
		assert.doesNotThrow(() => dispose());
	});
});

test("EXTERNAL_AGENT_SKILL_PATH overrides default skill path without touching real ~/.dsh", () => {
	withTempDir((dir) => {
		const prev = process.env.EXTERNAL_AGENT_SKILL_PATH;
		const custom = join(dir, "CUSTOM-SKILL.md");
		try {
			process.env.EXTERNAL_AGENT_SKILL_PATH = custom;
			assert.equal(defaultSkillPath(), custom);
		} finally {
			if (prev === undefined) delete process.env.EXTERNAL_AGENT_SKILL_PATH;
			else process.env.EXTERNAL_AGENT_SKILL_PATH = prev;
		}
	});
});

test("buildPromptGuidanceText honors lazy/full budgets, dedupes guidelines and filters inactive snippets", () => {
	const specs = makeSpecs();
	const lazyText = buildPromptGuidanceText(specs, ALWAYS_ON_TOOL_NAMES);
	assert.ok(lazyText.length <= LAZY_GUIDANCE_BUDGET, `lazy length ${lazyText.length} <= ${LAZY_GUIDANCE_BUDGET}`);
	assert.ok(lazyText.includes("external_agent_wait, external_agent_compare, external_agent_steer and external_agent_follow_up become active"));
	assert.ok(lazyText.includes("load the skill named external-agent"));
	assert.ok(lazyText.includes("<external-agent-notification"));
	assert.ok(lazyText.includes(".dsh/external-agent/templates/"));
	assert.ok(!lazyText.includes("LAZY_ONLY_SNIPPET_WAIT"), "inactive tool snippets omitted");
	assert.equal(lazyText.split(specs[0].promptGuidelines![1]).length - 1, 1, "duplicate guideline deduped");

	const fullText = buildPromptGuidanceText(specs, EXTERNAL_AGENT_TOOL_NAMES);
	assert.ok(fullText.length <= FULL_GUIDANCE_BUDGET, `full length ${fullText.length} <= ${FULL_GUIDANCE_BUDGET}`);
	assert.ok(!fullText.includes("become active for this session after"), "lazy hint omitted when active");
	for (const marker of ["LAZY_ONLY_SNIPPET_WAIT", "LAZY_ONLY_SNIPPET_COMPARE", "LAZY_ONLY_SNIPPET_STEER", "LAZY_ONLY_SNIPPET_FOLLOW"]) {
		assert.ok(fullText.includes(marker), `active snippet included: ${marker}`);
	}
	assert.equal(fullText.split(specs[0].promptGuidelines![1]).length - 1, 1, "guidelines still deduped in full mode");
});

test("buildPromptGuidanceText handles empty stub specs and oversized guideline lists within caps", () => {
	const stubLazy = buildPromptGuidanceText([], ALWAYS_ON_TOOL_NAMES);
	assert.ok(stubLazy.length > 100 && stubLazy.length <= LAZY_GUIDANCE_BUDGET);
	for (const n of EXTERNAL_AGENT_TOOL_NAMES) assert.ok(stubLazy.includes(n), `fallback mentions ${n}`);

	const stubFull = buildPromptGuidanceText([], [...ALWAYS_ON_TOOL_NAMES, ...LAZY_TOOL_NAMES]);
	assert.ok(stubFull.length <= FULL_GUIDANCE_BUDGET);

	const hugeSpecs: HubToolSpec[] = specsOverflow();
	assert.ok(buildPromptGuidanceText(hugeSpecs, ALWAYS_ON_TOOL_NAMES).length <= LAZY_GUIDANCE_BUDGET);
	assert.ok(buildPromptGuidanceText(hugeSpecs, EXTERNAL_AGENT_TOOL_NAMES).length <= FULL_GUIDANCE_BUDGET);
});

function specsOverflow(): HubToolSpec[] {
	return EXTERNAL_AGENT_TOOL_NAMES.map((name, i) => ({
		name,
		description: `desc ${name}`,
		parameters: {},
		promptSnippet: `snippet ${i} ${"s".repeat(120)}`,
		promptGuidelines: Array.from({ length: 8 }, (_, j) => `guideline-${i}-${j} ${"g".repeat(300)}`),
		execute: () => ({ content: [] }),
	}));
}

test("registerPromptGuidance registers interpolate:false section and renders per-owner active tools", () => {
	const sections: Array<Record<string, unknown>> = [];
	let orderRequested: string | undefined;
	let disposed = 0;
	const ctx = {
		systemPrompt: {
			getSectionOrder(name: string) {
				orderRequested = name;
				return 2800;
			},
			section(def: Record<string, unknown>) {
				sections.push(def);
				return () => {
					disposed++;
				};
			},
		},
	} as unknown as Context;

	const dispose = registerPromptGuidance(
		ctx,
		() => makeSpecs(),
		(ownerId) => (ownerId === "lazy-owner" ? [...ALWAYS_ON_TOOL_NAMES] : [...EXTERNAL_AGENT_TOOL_NAMES]),
	);
	assert.equal(orderRequested, "TOOL_SUBAGENT");
	assert.equal(sections.length, 1);
	const section = sections[0];
	assert.equal(section.name, PROMPT_SECTION_NAME);
	assert.equal(section.order, 2800);
	assert.equal(section.interpolate, false);

	const render = section.text as (c: unknown) => string;
	const lazyRendered = render({ agent: { id: "lazy-owner" } });
	assert.ok(lazyRendered.includes("become active for this session"));
	const fullRendered = render({ agent: { id: "active-owner" } });
	assert.ok(!fullRendered.includes("become active for this session"));
	assert.ok(render({}).length > 0);

	dispose();
	assert.equal(disposed, 1);
});
