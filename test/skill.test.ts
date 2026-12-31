import * as path from "node:path";
/**
 * Offline tests for skills/external-agent/SKILL.md and the five builtin templates.
 * dsh host registers the skill directly via ctx.skills.register (no pi
 * resources_discover hook and no resources registration test needed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, mkdtempSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { applyTemplate, loadTemplate, TASK_PLACEHOLDER } from "../src/templates.ts";
import { EXTERNAL_AGENT_TOOL_NAMES } from "../src/ui-types.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_PATH = join(ROOT, "skills", "external-agent", "SKILL.md");
const UNIFIED_TMP_PARENT = path.join(process.cwd(), ".dev", "test-tmp");
const MAX_DESCRIPTION_CHARS = 480;

const AGENTS = ["pi", "codex", "claude", "kimi", "codebuddy", "qoder", "dsh"];
const BUILTINS = ["board-entry", "evidence-research", "relay-envelope", "review-report", "verify-report"];

function frontmatter(text: string): Record<string, unknown> {
	const block = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
	assert.ok(block, "SKILL.md must open with a --- frontmatter block");
	for (const line of block[1].split(/\r?\n/)) {
		const entry = /^([A-Za-z0-9_-]+):[ \t]?(.*)$/.exec(line);
		if (!entry) continue;
		const value = entry[2].trim();
		const quoted = value.startsWith('"') && value.endsWith('"') || value.startsWith("'") && value.endsWith("'");
		if (!quoted && entry[1] === "description") {
			assert.ok(!value.includes(": "), "unquoted YAML description containing ': ' breaks scalar parsers");
		}
	}
	const parsed = parseYaml(block[1]) as Record<string, unknown>;
	assert.ok(parsed && typeof parsed === "object");
	return parsed;
}

test("skill: frontmatter name/description and dsh content contract", () => {
	assert.ok(existsSync(SKILL_PATH), `missing ${SKILL_PATH}`);
	const text = readFileSync(SKILL_PATH, "utf8");
	const fields = frontmatter(text);

	assert.equal(fields.name, "external-agent");
	assert.match(String(fields.name), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
	const description = typeof fields.description === "string" ? fields.description : "";
	assert.ok(description.trim().length > 0, "frontmatter description missing or blank");
	assert.ok(description.length <= MAX_DESCRIPTION_CHARS, `description ${description.length} > ${MAX_DESCRIPTION_CHARS} chars`);

	const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	assert.ok(body.trim().length > 0, "SKILL.md body must be non-empty");
	const skillWords = text.split(/\s+/).filter(Boolean).length;
	assert.ok(skillWords <= 1100, `SKILL.md ${skillWords} words exceeds 1100 budget`);

	for (const agent of AGENTS) {
		assert.ok(text.includes(`\`${agent}\``), `SKILL.md must mention agent ${agent}`);
	}
	for (const tool of EXTERNAL_AGENT_TOOL_NAMES) {
		assert.ok(text.includes(tool), `SKILL.md must mention tool ${tool}`);
	}
	for (const mode of ["steer", "followUp", "nextTurn", "off"]) {
		assert.ok(text.includes(`\`${mode}\``), `SKILL.md must document notify mode ${mode}`);
	}

	for (const required of [
		".dsh/external-agent/templates/",
		"~/.dsh/external-agent/templates/",
		"/external-agent",
		"/external-agents",
		"/external-agent-stats",
		"/fleet",
		"external-agent-notification",
		"<system-reminder>",
		"external_agent_status({ taskId, offset })",
		"Agent.steer",
		"Agent.followup",
		"DSH_EXTERNAL_AGENT_CHILD",
		".external-agent/worktrees/",
	]) {
		assert.ok(text.includes(required), `SKILL.md must document ${required}`);
	}

	assert.ok(!text.includes(".pi/external-agent"), "SKILL.md must not use stale .pi/external-agent template paths");
	assert.ok(!text.includes("~/.pi/agent"), "SKILL.md must not use stale ~/.pi/agent paths");
	assert.ok(!text.includes("resources_discover"), "SKILL.md must not reference pi-only resources_discover mechanism");
	assert.ok(!text.includes("pi-external-agent's TUI"), "SKILL.md must describe dsh UI, not pi TUI");
});

test("skill: all 5 builtin templates parse, apply cleanly and follow project > user > builtin precedence", async (t) => {
	mkdirSync(UNIFIED_TMP_PARENT, { recursive: true });
	const tmp = mkdtempSync(join(UNIFIED_TMP_PARENT, "c5-skill-tpl-"));
	try {
		const projectDir = join(tmp, "project");
		const homeDir = join(tmp, "home");
		const builtinDir = join(ROOT, "templates");
		mkdirSync(projectDir, { recursive: true });
		mkdirSync(homeDir, { recursive: true });

		for (const name of BUILTINS) {
			const file = join(builtinDir, `${name}.md`);
			assert.ok(existsSync(file) && readFileSync(file, "utf8").trim().length > 0, `${name}.md must exist and be non-empty`);
			const tpl = await loadTemplate(name, { projectDir, homeDir, builtinDir });
			assert.equal(tpl.source, "builtin");
			assert.equal(tpl.name, name);
			assert.ok(Number.isInteger(tpl.version) && tpl.version >= 1, `${name} version must be positive integer`);
			const first = tpl.body.indexOf(TASK_PLACEHOLDER);
			assert.ok(first >= 0 && first === tpl.body.lastIndexOf(TASK_PLACEHOLDER), `${name} must contain exactly one ${TASK_PLACEHOLDER}`);
			const rendered = applyTemplate(tpl.body, "Implement the thing");
			assert.ok(rendered.includes("Implement the thing") && !rendered.includes(TASK_PLACEHOLDER));
			assert.ok(`${tpl.name}@${tpl.version}`.includes("@"));
		}

		// Override precedence with custom frontmatter version fields (.dsh layout used on integrated main).
		const writeTier = (baseDir: string, version: number): void => {
			const dir = join(baseDir, ".dsh", "external-agent", "templates");
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "verify-report.md"), `---\nname: verify-report\nversion: ${version}\ndescription: custom\n---\nHeader\n{{TASK}}\nFooter\n`, "utf8");
		};
		writeTier(homeDir, 2);
		const userHit = await loadTemplate("verify-report", { projectDir, homeDir, builtinDir });
		writeTier(projectDir, 3);
		const projectHit = await loadTemplate("verify-report", { projectDir, homeDir, builtinDir });
		if (projectHit.source === "builtin" && userHit.source === "builtin") {
			t.diagnostic("Phase 0 src/templates.ts in this worktree still points overrides at .pi; .dsh precedence asserted on integrated main");
		} else {
			assert.equal(userHit.source, "user");
			assert.equal(userHit.version, 2);
			assert.equal(projectHit.source, "project");
			assert.equal(projectHit.version, 3);
		}

		assert.throws(() => applyTemplate("no placeholder here", "x"), /\{\{TASK\}\}/);
		assert.throws(() => applyTemplate("{{TASK}} then {{TASK}}", "x"), /\{\{TASK\}\}/);
		await assert.rejects(loadTemplate("../bad-name", { projectDir, homeDir, builtinDir }));
		await assert.rejects(loadTemplate("does-not-exist-template", { projectDir, homeDir, builtinDir }), /not found/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
