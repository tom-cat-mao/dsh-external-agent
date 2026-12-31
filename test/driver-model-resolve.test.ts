/**
 * Pure fuzzy model resolution tests (ported from pi-external-agent model-resolve.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatModelResolveError, resolveModel, type ModelChoice } from "../src/model-resolve.ts";

// ---------------------------------------------------------------------------
// Pure resolver unit tests
// ---------------------------------------------------------------------------

const CATALOG: ModelChoice[] = [
	{
		value: "tomcat-openai/dog/gemini-4-hydrogen",
		label: "tomcat-openai/dog/gemini-4-hydrogen",
		id: "dog/gemini-4-hydrogen",
		name: "Gemini 4 Hydrogen",
		provider: "tomcat-openai",
	},
	{
		value: "tomcat-openai/dog/gemini-4-flash",
		label: "tomcat-openai/dog/gemini-4-flash",
		id: "dog/gemini-4-flash",
		name: "Gemini 4 Flash",
		provider: "tomcat-openai",
	},
	{
		value: "tomcat-anthropic/dog/claude-sonnet-5-5",
		label: "tomcat-anthropic/dog/claude-sonnet-5-5",
		id: "dog/claude-sonnet-5-5",
		name: "Claude Sonnet 5.5",
		provider: "tomcat-anthropic",
	},
	{
		value: "tomcat-anthropic/dog/claude-sonnet-4-5",
		label: "tomcat-anthropic/dog/claude-sonnet-4-5",
		id: "dog/claude-sonnet-4-5",
		name: "Claude Sonnet 4.5",
		provider: "tomcat-anthropic",
	},
	{
		value: "provider-a/shared-model",
		label: "provider-a/shared-model",
		id: "shared-model",
		name: "shared-model",
		provider: "provider-a",
	},
	{
		value: "provider-b/shared-model",
		label: "provider-b/shared-model",
		id: "shared-model",
		name: "shared-model",
		provider: "provider-b",
	},
	{
		value: "openrouter/llama-3:free",
		label: "openrouter/llama-3:free",
		id: "llama-3:free",
		name: "Llama 3 Free",
		provider: "openrouter",
	},
];

test("resolveModel Tier 0: exact value, label, id, and ambiguous id across providers", () => {
	const byValue = resolveModel("tomcat-openai/dog/gemini-4-hydrogen", CATALOG);
	assert.equal(byValue.ok, true);
	if (byValue.ok) {
		assert.equal(byValue.exact, true);
		assert.equal(byValue.choice.value, "tomcat-openai/dog/gemini-4-hydrogen");
	}

	const byId = resolveModel("dog/gemini-4-flash", CATALOG);
	assert.equal(byId.ok, true);
	if (byId.ok) {
		assert.equal(byId.exact, true);
		assert.equal(byId.choice.value, "tomcat-openai/dog/gemini-4-flash");
	}

	// Ambiguous exact id across providers must NOT fall through
	const amb = resolveModel("shared-model", CATALOG);
	assert.equal(amb.ok, false);
	if (!amb.ok) {
		assert.equal(amb.kind, "ambiguous");
		if (amb.kind === "ambiguous") {
			assert.equal(amb.matches.length, 2);
		}
	}
});

test("resolveModel Tier 1: case-insensitive, separator normalization, and tail segment", () => {
	for (const query of ["gemini-4-hydrogen", "GEMINI_4_HYDROGEN", "gemini 4 hydrogen"]) {
		const res = resolveModel(query, CATALOG);
		assert.equal(res.ok, true, `expected "${query}" to resolve`);
		if (res.ok) {
			assert.equal(res.exact, false);
			assert.equal(res.choice.value, "tomcat-openai/dog/gemini-4-hydrogen");
		}
	}
});

test("resolveModel Tier 2: multi-token and dot-separated version matching", () => {
	const hydrogen = resolveModel("Hydrogen", CATALOG);
	assert.equal(hydrogen.ok, true);
	if (hydrogen.ok) assert.equal(hydrogen.choice.value, "tomcat-openai/dog/gemini-4-hydrogen");

	const sonnet55 = resolveModel("sonnet 5.5", CATALOG);
	assert.equal(sonnet55.ok, true);
	if (sonnet55.ok) assert.equal(sonnet55.choice.value, "tomcat-anthropic/dog/claude-sonnet-5-5");

	const openaiFlash = resolveModel("openai flash", CATALOG);
	assert.equal(openaiFlash.ok, true);
	if (openaiFlash.ok) assert.equal(openaiFlash.choice.value, "tomcat-openai/dog/gemini-4-flash");

	const amb = resolveModel("sonnet", CATALOG);
	assert.equal(amb.ok, false);
	if (!amb.ok) {
		assert.equal(amb.kind, "ambiguous");
		if (amb.kind === "ambiguous") assert.equal(amb.matches.length, 2);
	}
});

test("formatModelResolveError: truncation (+N more) and small vs large catalog suggestions", () => {
	const many: ModelChoice[] = Array.from({ length: 12 }, (_, i) => ({
		value: `p${i}/gemini-${i}`,
		label: `p${i}/gemini-${i}`,
		id: `gemini-${i}`,
		name: `Gemini ${i}`,
		provider: `p${i}`,
	}));

	const amb = resolveModel("gemini", many);
	assert.equal(amb.ok, false);
	if (!amb.ok) {
		const msg = formatModelResolveError(amb, { agent: "pi", totalChoices: many.length });
		assert.match(msg, /ambiguous \(12 matches:/);
		assert.match(msg, /\+4 more/);
	}

	const notFoundLarge = resolveModel("nonexistent-gemini-99", many);
	assert.equal(notFoundLarge.ok, false);
	if (!notFoundLarge.ok) {
		if (notFoundLarge.kind !== "not-found") assert.fail("expected not-found");
		const msg = formatModelResolveError(notFoundLarge, { agent: "pi", totalChoices: many.length });
		assert.match(msg, /closest:/);
		assert.equal(notFoundLarge.suggestions.length, 8);
	}

	const notFoundSmall = resolveModel("nonexistent", CATALOG);
	assert.equal(notFoundSmall.ok, false);
	if (!notFoundSmall.ok) {
		if (notFoundSmall.kind !== "not-found") assert.fail("expected not-found");
		const msg = formatModelResolveError(notFoundSmall, { agent: "pi", totalChoices: CATALOG.length });
		assert.match(msg, /available:/);
		assert.equal(notFoundSmall.suggestions.length, CATALOG.length);
	}
});

