/**
 * TypeBox / JSON-Schema object root -> dsh `defineTool` ParameterSchemaSpec DSL.
 *
 * dsh's root `parameters` is a property map (never `{ type: 'object' }`) with
 * per-property `required: true`, explicit boolean `additionalProperties` on
 * nested object values, and no numeric/length/pattern range keywords. Range
 * keywords are stripped and folded into `description` notes so nothing is lost.
 */

import { parameterSchemaSpecToJsonSchema } from "@deepseek-ai/dsh-tools";
import type {
	ParameterPropertySpec,
	ParameterSchemaSpec,
	ValueSchemaSpec,
} from "@deepseek-ai/dsh-tools";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteJsonNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0);
}

/** Lossless JSON check matching dsh's snapshotJsonValue (no undefined fields/holes/non-finite). */
function isLosslessJson(value: unknown, seen = new Set<object>()): boolean {
	if (value === null || typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return isFiniteJsonNumber(value);
	if (typeof value !== "object") return false;
	if (seen.has(value)) return false;
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			if (Object.keys(value).length !== value.length) return false;
			return value.every((entry) => isLosslessJson(entry, seen));
		}
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) return false;
		for (const key of Object.keys(value)) {
			if (!isLosslessJson((value as Record<string, unknown>)[key], seen)) return false;
		}
		return true;
	} finally {
		seen.delete(value);
	}
}

function scalarMatchesType(type: string, value: unknown): boolean {
	switch (type) {
		case "string":
			return typeof value === "string";
		case "number":
			return isFiniteJsonNumber(value);
		case "integer":
			return isFiniteJsonNumber(value) && Number.isInteger(value);
		case "boolean":
			return typeof value === "boolean";
		case "null":
			return value === null;
		default:
			return false;
	}
}

function convertAnnotations(
	node: Record<string, unknown>,
	description: string | undefined,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (description) out.description = description;
	if (typeof node.title === "string") out.title = node.title;
	if (node.default !== undefined && isLosslessJson(node.default)) out.default = node.default;
	if (node.examples !== undefined && isLosslessJson(node.examples)) out.examples = node.examples;
	return out;
}

function appendConstraintNotes(node: Record<string, unknown>, base: string | undefined): string | undefined {
	const plain = base ?? "";
	const lower = plain.toLowerCase();
	const notes: string[] = [];

	if (typeof node.minimum === "number" && Number.isFinite(node.minimum)) {
		const text = String(node.minimum);
		if (!lower.includes(`min: ${node.minimum}`) && !lower.includes(`minimum: ${node.minimum}`) && !(lower.includes("minimum") && lower.includes(text))) {
			notes.push(`min: ${text}`);
		}
	}
	if (typeof node.maximum === "number" && Number.isFinite(node.maximum)) {
		const text = String(node.maximum);
		if (!lower.includes(`max: ${node.maximum}`) && !lower.includes(`maximum: ${node.maximum}`) && !(lower.includes("maximum") && lower.includes(text))) {
			notes.push(`max: ${text}`);
		}
	}
	if (typeof node.exclusiveMinimum === "number" && Number.isFinite(node.exclusiveMinimum)) {
		const fragment = `> ${node.exclusiveMinimum}`;
		if (!plain.includes(fragment)) notes.push(fragment);
	}
	if (typeof node.exclusiveMaximum === "number" && Number.isFinite(node.exclusiveMaximum)) {
		const fragment = `< ${node.exclusiveMaximum}`;
		if (!plain.includes(fragment)) notes.push(fragment);
	}
	for (const key of ["minLength", "maxLength", "pattern", "minItems", "maxItems"] as const) {
		const raw = node[key];
		if (typeof raw !== "string" && typeof raw !== "number") continue;
		const fragment = `${key}: ${raw}`;
		if (!plain.includes(fragment) && !lower.includes(key.toLowerCase())) notes.push(fragment);
	}

	if (notes.length === 0) return base;
	const suffix = `(${notes.join(", ")})`;
	return base ? `${base} ${suffix}` : suffix;
}

/** Convert one JSON Schema node into a dsh value schema spec (never carries `required`). */
export function toValueSchemaSpec(input: unknown): ValueSchemaSpec {
	if (!isRecord(input)) return { type: "json" };

	const rawOneOf = Array.isArray(input.oneOf) ? input.oneOf : undefined;
	if (rawOneOf && rawOneOf.length >= 2 && input.type === undefined) {
		const branches = rawOneOf.map((entry) => toValueSchemaSpec(entry));
		return {
			...convertAnnotations(input, appendConstraintNotes(input, typeof input.description === "string" ? input.description : undefined)),
			oneOf: branches,
		} as unknown as ValueSchemaSpec;
	}

	let type = typeof input.type === "string" ? input.type : undefined;
	if (!type && input.properties !== undefined) type = "object";
	const description = appendConstraintNotes(input, typeof input.description === "string" ? input.description : undefined);
	const annotations = convertAnnotations(input, description);

	if (type === "string" || type === "number" || type === "integer" || type === "boolean" || type === "null") {
		const out: Record<string, unknown> = { type, ...annotations };
		if (Array.isArray(input.enum)) {
			const valid = input.enum.filter((entry) => scalarMatchesType(type!, entry));
			if (valid.length > 0) out.enum = valid;
		}
		if (input.const !== undefined && scalarMatchesType(type, input.const)) out.const = input.const;
		return out as unknown as ValueSchemaSpec;
	}

	if (type === "array") {
		const out: Record<string, unknown> = { type: "array", ...annotations };
		if (input.items !== undefined && !Array.isArray(input.items)) out.items = toValueSchemaSpec(input.items);
		return out as unknown as ValueSchemaSpec;
	}

	if (type === "object") {
		return {
			type: "object",
			...annotations,
			properties: toParameterPropertyMap(input),
			additionalProperties: input.additionalProperties === true,
		} as unknown as ValueSchemaSpec;
	}

	return { ...annotations, type: "json" } as ValueSchemaSpec;
}

/** Property-map conversion for `object` nodes and object roots. */
export function toParameterPropertyMap(objectSchema: Record<string, unknown>): ParameterSchemaSpec {
	const rawProps = isRecord(objectSchema.properties) ? objectSchema.properties : {};
	const required = new Set(
		Array.isArray(objectSchema.required)
			? objectSchema.required.filter((entry): entry is string => typeof entry === "string")
			: [],
	);
	const result: ParameterSchemaSpec = {};
	for (const [key, raw] of Object.entries(rawProps)) {
		const spec = toValueSchemaSpec(raw);
		const entry: ParameterPropertySpec = required.has(key) ? ({ ...spec, required: true } as ParameterPropertySpec) : (spec as ParameterPropertySpec);
		Object.defineProperty(result, key, { value: entry, enumerable: true, configurable: true, writable: true });
	}
	return result;
}

/**
 * Convert a TypeBox/JSON-Schema `{ type: 'object', properties, required }` root
 * into the dsh root property map expected by `defineTool`.
 */
export function typeboxToParameterSpec(schema: unknown): ParameterSchemaSpec {
	if (!isRecord(schema)) return {};
	if (isRecord(schema.properties) || Array.isArray(schema.required)) {
		return toParameterPropertyMap(schema);
	}
	const out: ParameterSchemaSpec = {};
	for (const [key, value] of Object.entries(schema)) {
		if (!isRecord(value)) continue;
		const clean: Record<string, unknown> = { ...value };
		const requiredFlag = clean.required === true;
		delete clean.required;
		const spec = toValueSchemaSpec(clean);
		Object.defineProperty(out, key, {
			value: requiredFlag ? { ...spec, required: true } : spec,
			enumerable: true,
			configurable: true,
			writable: true,
		});
	}
	return out;
}

/** True when a schema converts and compiles cleanly through dsh's parameter DSL compiler. */
export function isToolSchemaCompilable(schema: unknown): boolean {
	try {
		const spec = typeboxToParameterSpec(schema);
		parameterSchemaSpecToJsonSchema(spec);
		return true;
	} catch {
		return false;
	}
}
