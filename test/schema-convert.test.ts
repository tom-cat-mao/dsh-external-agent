import test from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { defineTool, parameterSchemaSpecToJsonSchema, validateArgs } from "@deepseek-ai/dsh-tools";
import type { ParameterSchemaSpec, ValueSchemaSpec } from "@deepseek-ai/dsh-tools";
import { isToolSchemaCompilable, typeboxToParameterSpec } from "../src/platform/schema-convert.ts";
import { getToolSpecs } from "../src/hub/tools.ts";
import { createDshToolDefinitions } from "../src/platform/tool-runner.ts";
import { EXTERNAL_AGENT_TOOL_NAMES } from "../src/ui-types.ts";

test("typeboxToParameterSpec converts object root to per-property map and strips TypeBox markers", () => {
	const schema = Type.Object({
		agent: Type.Union([Type.Literal("pi"), Type.Literal("codex")]),
		task: Type.String({ description: "Task text" }),
		nested: Type.Optional(
			Type.Object({
				command: Type.String(),
				note: Type.Optional(Type.String()),
			}),
		),
		plainEnum: Type.Optional({ type: "string", enum: ["a", "b"], description: "Pick one" }),
	});
	// Simulate TypeBox plain-enum union helper replacing top-level union with string enum.
	(schema.properties as Record<string, unknown>).agent = { type: "string", enum: ["pi", "codex"] };

	const out = typeboxToParameterSpec(schema);
	assert.equal((out as Record<string, unknown>).type, undefined);
	assert.equal((out as Record<string, unknown>).properties, undefined);
	assert.deepEqual(Object.keys(out), ["agent", "task", "nested", "plainEnum"]);
	assert.equal((out.agent as { required?: boolean }).required, true);
	assert.equal((out.task as { required?: boolean }).required, true);
	assert.equal((out.nested as { required?: boolean }).required, undefined);
	assert.equal((out.plainEnum as { enum?: string[] }).enum?.join(","), "a,b");

	const nested = out.nested as unknown as {
		type: string;
		additionalProperties: boolean;
		properties: Record<string, { required?: boolean }>;
	};
	assert.equal(nested.type, "object");
	assert.equal(nested.additionalProperties, false);
	assert.equal(nested.properties.command.required, true);
	assert.equal(nested.properties.note.required, undefined);
	assert.equal("required" in (nested as unknown as Record<string, unknown>) && Array.isArray((nested as unknown as Record<string, unknown>).required), false);
	for (const key of Object.keys(out)) {
		const prop = out[key] as unknown as Record<string, unknown>;
		assert.equal("~optional" in prop, false, `~optional leaked on ${key}`);
	}
	assert.equal(isToolSchemaCompilable(schema), true);
});

test("constraint keywords are stripped and appended as concise description notes", () => {
	const out = typeboxToParameterSpec({
		type: "object",
		properties: {
			n: { type: "number", minimum: 1, maximum: 10, exclusiveMinimum: 0, exclusiveMaximum: 11, description: "Count" },
			s: { type: "string", minLength: 3, maxLength: 20, pattern: "^[a-z]+$" },
			a: { type: "array", minItems: 2, maxItems: 5, items: { type: "integer" } },
			already: { type: "number", minimum: 5, description: "Minimum 5 allowed; min: 5" },
		},
	}) as unknown as Record<string, Record<string, unknown>>;

	assert.equal(out.n.type, "number");
	assert.equal("minimum" in out.n, false);
	assert.equal("maximum" in out.n, false);
	assert.equal("exclusiveMinimum" in out.n, false);
	assert.ok(String(out.n.description).includes("Count"));
	assert.ok(String(out.n.description).includes("min: 1"));
	assert.ok(String(out.n.description).includes("max: 10"));

	assert.equal("minLength" in out.s, false);
	assert.ok(String(out.s.description).includes("minLength: 3"));
	assert.ok(String(out.s.description).includes("pattern: ^[a-z]+$"));

	assert.equal("minItems" in out.a, false);
	assert.ok(String(out.a.description).includes("minItems: 2"));
	assert.equal(out.a.items && (out.a.items as { type: string }).type, "integer");

	assert.equal(String(out.already.description).includes("(min: 5"), false, "duplicate constraint not appended");
});

test("enum values preserved for scalar types, defaults/title/examples kept when lossless JSON", () => {
	const out = typeboxToParameterSpec({
		type: "object",
		properties: {
			s: { type: "string", enum: ["x", "y"], default: "x", title: "Mode", examples: ["x", "y"] },
			n: { type: "number", enum: [1, 2.5] },
			b: { type: "boolean", enum: [true, false] },
			badEnum: { type: "string", enum: [1, 2] },
			badDefault: { type: "string", default: undefined },
		},
	}) as unknown as Record<string, Record<string, unknown>>;

	assert.deepEqual(out.s.enum, ["x", "y"]);
	assert.equal(out.s.default, "x");
	assert.equal(out.s.title, "Mode");
	assert.deepEqual(out.s.examples, ["x", "y"]);
	assert.deepEqual(out.n.enum, [1, 2.5]);
	assert.deepEqual(out.b.enum, [true, false]);
	assert.equal("enum" in out.badEnum, false);
	assert.equal("default" in out.badDefault, false);
});

test("oneOf with >=2 branches compiles cleanly without type alongside", () => {
	const out = typeboxToParameterSpec({
		type: "object",
		required: ["v"],
		properties: {
			v: {
				description: "Either string or object",
				oneOf: [
					{ type: "string" },
					{ type: "object", required: ["id"], properties: { id: { type: "string" } } },
				],
			},
		},
	});
	const v = out.v as unknown as Record<string, unknown>;
	assert.equal("type" in v, false);
	assert.equal(Array.isArray(v.oneOf), true);
	assert.equal((v.oneOf as unknown[]).length, 2);
	assert.equal(v.required, true);
	assert.equal("required" in (v.oneOf as Record<string, unknown>[])[0], false);

	const compiled = parameterSchemaSpecToJsonSchema(out);
	assert.equal(validateArgs(out, { v: "abc" }).length, 0);
	assert.equal(validateArgs(out, { v: { id: "x" } }).length, 0);
	assert.ok(validateArgs(out, { v: 123 }).length > 0);
	assert.ok(compiled);
});

test("explicit additionalProperties: true on nested object is preserved", () => {
	const out = typeboxToParameterSpec({
		type: "object",
		properties: {
			open: { type: "object", additionalProperties: true, properties: { a: { type: "string" } } },
		},
	});
	assert.equal((out.open as unknown as { additionalProperties: boolean }).additionalProperties, true);
});

test("all 7 hub tool schemas convert and build defineTool definitions with exact contract shape", () => {
	const specs = getToolSpecs();
	assert.deepEqual(specs.map((s) => s.name), [...EXTERNAL_AGENT_TOOL_NAMES]);
	assert.notEqual(specs[0], getToolSpecs()[0], "getToolSpecs returns fresh objects");

	const definitions = createDshToolDefinitions({
		resolveContext: () => ({ ownerId: "test-owner", cwd: process.cwd(), sessionDir: process.cwd() }),
	});
	assert.equal(definitions.length, 7);
	assert.deepEqual(definitions.map((d) => d.name), [...EXTERNAL_AGENT_TOOL_NAMES]);
	for (const def of definitions) {
		assert.equal(def.host, "independent");
		assert.equal(def.timeoutMs, undefined);
		assert.equal("guidance" in def, false);
		assert.ok(def.output && typeof def.output.render === "function");
		assert.ok(def.output.schema);
		if (def.name === "external_agent_wait") {
			assert.equal("isConcurrencySafe" in def, false);
		} else {
			assert.equal(typeof def.isConcurrencySafe, "function");
		}
	}

	// Required parameter validation still enforced by defineTool on dsh side.
	const startDef = definitions.find((d) => d.name === "external_agent_start")!;
	return startDef.execute({ task: "no agent" }, {} as never).then(
		() => assert.fail("expected validation error for missing agent"),
		(err: unknown) => assert.match(String(err), /agent/),
	);
});

test("isToolSchemaCompilable returns false for circular or invalid schemas", () => {
	const circular: Record<string, unknown> = { type: "object", properties: {} };
	(circular.properties as Record<string, unknown>).self = circular;
	assert.equal(isToolSchemaCompilable(circular), false);
	assert.equal(typeof ({} as ValueSchemaSpec), "object"); // type import smoke
	const ps: ParameterSchemaSpec = {};
	assert.deepEqual(ps, {});
});
