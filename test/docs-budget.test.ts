/**
 * Ports pi-external-agent's documentation model to the dsh plugin repository:
 *   - word and line budgets for AGENTS.md, docs/, postmortems, READMEs and decision notes
 *   - present-tense docs carry no change-of-state history words
 *   - decision notes have exact four H2 sections in order and numbered alternatives
 *     with "Strongest reason:" and "Why rejected:"
 *   - no INDEX.md under .agents/notes
 *   - CLAUDE.md is a symlink to AGENTS.md (never double-counted)
 *   - AGENTS.md and README relative links resolve to existing files
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const NOTE_HEADINGS = ["## Problem", "## Decision", "## Alternatives considered", "## Consequences"];
const AGENTS_HEADINGS = ["## Layout", "## Commands", "## Invariants", "## Documentation rules"];
const HISTORY_WORDS = /previously|no longer|renamed|used to|以前|不再|改名为/i;
const LINK = /\]\(([^)]+)\)/g;
const ALT_START = /^\s*(\d+)[.)]\s+(.*)$/;

const REQUIRED_DOCS = [
	"docs/architecture.md",
	"docs/adapters.md",
	"docs/capabilities.md",
	"docs/prompt-surface.md",
	"docs/dsh.md",
	"docs/kimi.md",
	"docs/qoder.md",
	"docs/fleet.md",
	"docs/host-plugin.md",
	"docs/release.md",
];

function read(rel: string): string {
	const full = join(ROOT, rel);
	assert.ok(existsSync(full), `${rel}: required file is missing`);
	return readFileSync(full, "utf8");
}

function words(text: string): number {
	return text.split(/\s+/).filter(Boolean).length;
}

function lines(text: string): number {
	const split = text.split("\n");
	if (split.length > 0 && split[split.length - 1] === "") split.pop();
	return split.length;
}

function markdownFiles(dirRel: string, recursive = true): string[] {
	const dir = join(ROOT, dirRel);
	if (!existsSync(dir)) return [];
	const found: string[] = [];
	const walk = (current: string): void => {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const full = join(current, entry.name);
			if (entry.isDirectory()) {
				if (recursive) walk(full);
			} else if (entry.isFile() && entry.name.endsWith(".md")) {
				found.push(relative(ROOT, full));
			}
		}
	};
	walk(dir);
	return found.sort();
}

function alternativeBlocks(text: string): Array<{ label: string; text: string }> {
	const heading = text.match(/^## Alternatives considered[ \t]*$/m);
	if (!heading || heading.index === undefined) return [];
	const rest = text.slice(heading.index + heading[0].length);
	const end = rest.search(/^## /m);
	const section = end === -1 ? rest : rest.slice(0, end);
	const blocks: Array<{ label: string; text: string }> = [];
	let current: { label: string; text: string } | null = null;
	for (const line of section.split("\n")) {
		const start = line.match(ALT_START);
		if (start) {
			if (current) blocks.push(current);
			current = { label: start[1], text: start[2] };
		} else if (current) {
			current.text += `\n${line}`;
		}
	}
	if (current) blocks.push(current);
	return blocks;
}

function relativeLinkTargets(markdown: string): string[] {
	const out: string[] = [];
	for (const match of markdown.matchAll(LINK)) {
		const raw = match[1].trim().split(/\s+/)[0];
		if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(raw)) continue;
		const clean = raw.split("#")[0].split("?")[0];
		if (clean) out.push(clean);
	}
	return out;
}

test("documentation budgets: words and lines", () => {
	const violations: string[] = [];
	const checkWords = (rel: string, max: number): void => {
		const count = words(read(rel));
		if (count > max) violations.push(`${rel}: ${count} words exceeds the ${max}-word budget`);
	};
	const checkLines = (rel: string, max: number): void => {
		const count = lines(read(rel));
		if (count > max) violations.push(`${rel}: ${count} lines exceeds the ${max}-line budget`);
	};

	checkWords("AGENTS.md", 550);
	const topDocs = markdownFiles("docs", false);
	assert.deepEqual(topDocs, [...REQUIRED_DOCS].sort(), "docs/ top-level file set matches planned docs");
	for (const rel of topDocs) checkWords(rel, 650);
	for (const rel of markdownFiles("docs/postmortem")) checkWords(rel, 800);
	for (const rel of ["README.md", "README.zh-CN.md"]) checkLines(rel, 70);
	const notes = markdownFiles(".agents/notes");
	assert.ok(notes.length >= 20, `expected at least 20 decision notes, found ${notes.length}`);
	for (const rel of notes) checkLines(rel, 120);

	assert.deepEqual(violations, [], `documentation budgets exceeded:\n${violations.join("\n")}`);
});

test("present-tense docs contain no history words", () => {
	const violations: string[] = [];
	const presentTense = ["AGENTS.md", ...markdownFiles("docs", false)];
	for (const rel of presentTense) {
		read(rel)
			.split("\n")
			.forEach((line, index) => {
				const match = line.match(HISTORY_WORDS);
				if (match) violations.push(`${rel}:${index + 1}: history word "${match[0]}"`);
			});
	}
	assert.deepEqual(violations, [], `history words in present-tense docs:\n${violations.join("\n")}`);
});

test("decision notes have exact four H2 sections in order and complete alternatives", () => {
	const violations: string[] = [];
	for (const rel of markdownFiles(".agents/notes")) {
		const text = read(rel);
		if (!text.startsWith("# ")) violations.push(`${rel}: must start with an H1 title`);
		const h2s = text
			.split("\n")
			.map((line) => line.replace(/\s+$/, ""))
			.filter((line) => line.startsWith("## "));
		if (JSON.stringify(h2s) !== JSON.stringify(NOTE_HEADINGS)) {
			violations.push(`${rel}: H2 headings ${JSON.stringify(h2s)} != ${JSON.stringify(NOTE_HEADINGS)}`);
		}
		const blocks = alternativeBlocks(text);
		if (blocks.length < 2) violations.push(`${rel}: expected at least 2 numbered alternatives, got ${blocks.length}`);
		for (const block of blocks) {
			if (!block.text.includes("Strongest reason:")) {
				violations.push(`${rel}: alternative ${block.label} is missing "Strongest reason:"`);
			}
			if (!block.text.includes("Why rejected:")) {
				violations.push(`${rel}: alternative ${block.label} is missing "Why rejected:"`);
			}
		}
	}
	assert.deepEqual(violations, [], `note template violations:\n${violations.join("\n")}`);
});

test("no INDEX.md exists under .agents/notes and postmortems follow section format", () => {
	const found = markdownFiles(".agents/notes").filter((rel) => basename(rel) === "INDEX.md");
	assert.deepEqual(found, [], `.agents/notes must not contain INDEX.md:\n${found.join("\n")}`);
	const postmortems = markdownFiles("docs/postmortem");
	assert.ok(postmortems.length >= 2);
	for (const rel of postmortems) {
		const h2s = read(rel).split("\n").filter((l) => l.startsWith("## "));
		assert.deepEqual(h2s, ["## What happened", "## Unverified", "## What the implementation rests on"], rel);
	}
});

test("CLAUDE.md is a symlink to AGENTS.md", () => {
	const full = join(ROOT, "CLAUDE.md");
	const st = lstatSync(full);
	assert.ok(st.isSymbolicLink(), "CLAUDE.md must be a symlink");
	assert.equal(readlinkSync(full), "AGENTS.md");
	assert.equal(readFileSync(full, "utf8"), read("AGENTS.md"));
});

test("AGENTS.md H2 structure, doc index links and relative links resolve", () => {
	const text = read("AGENTS.md");
	const h2s = text.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.startsWith("## "));
	assert.deepEqual(h2s, AGENTS_HEADINGS);

	const broken: string[] = [];
	for (const target of relativeLinkTargets(text)) {
		if (!existsSync(join(ROOT, target))) broken.push(target);
	}
	assert.deepEqual(broken, [], `broken relative links in AGENTS.md: ${broken.join(", ")}`);

	const targets = new Set(relativeLinkTargets(text));
	for (const doc of REQUIRED_DOCS) assert.ok(targets.has(doc), `AGENTS.md index must link ${doc}`);
});

test("README language switchers and relative links resolve", () => {
	const en = read("README.md").split("\n");
	const zh = read("README.zh-CN.md").split("\n");
	assert.ok(en[2]?.includes("[中文](README.zh-CN.md)"), "README.md line 3 must link Chinese README");
	assert.ok(zh[2]?.includes("[English](README.md)"), "README.zh-CN.md line 3 must link English README");
	for (const [name, content] of [["README.md", en.join("\n")], ["README.zh-CN.md", zh.join("\n")]] as const) {
		const broken = relativeLinkTargets(content).filter((target) => !existsSync(join(ROOT, target)));
		assert.deepEqual(broken, [], `${name} broken relative links: ${broken.join(", ")}`);
	}
});
