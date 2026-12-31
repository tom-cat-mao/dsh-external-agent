/**
 * Bridge contract between ported hub tool logic (src/hub/tools.ts) and the dsh
 * tool registry / host UI / slash commands. C1 implements both functions here;
 * C3 (plugin/HTTP/commands) and C5 (budget tests) import these exact signatures.
 */

import { randomUUID } from "node:crypto";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import { getToolSpecs } from "../hub/tools.ts";
import { UNOWNED_OWNER } from "../hub/registry.ts";
import type { HubToolSpec, ToolExecutionShim, ToolTextResult } from "../hub/host-types.ts";
import { typeboxToParameterSpec } from "./schema-convert.ts";

export interface RunToolContext {
	/** Owning dsh session/agent id (`String(agent.id)`). */
	ownerId: string;
	/** Resolved session working directory. */
	cwd: string;
	/** Per-session durable directory used for answer archive and default board file. */
	sessionDir: string;
	signal?: AbortSignal;
	onUpdate?: (partial: { content: Array<{ type: string; text?: string }>; details?: unknown }) => void;
}

export interface RunToolResult {
	text: string;
	details: Record<string, unknown>;
	isError?: boolean;
	/** Present for paged answer reads (external_agent_status with offset). */
	page?: { text: string; nextOffset?: number; eof: boolean };
}

export interface CreateDshToolOptions {
	/** Build per-execution RunToolContext from dsh ToolRunContext. */
	resolveContext: (exec: ToolRunContext) => RunToolContext;
}

/**
 * Deep copy into lossless plain JSON (dsh rejects `undefined` properties, holes,
 * non-finite numbers and non-plain prototypes in `output` and `presentationMeta`).
 */
export function toJsonSafe(value: unknown, seen = new Set<object>()): unknown {
	if (value === null) return null;
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
	if (typeof value !== "object") return undefined;
	if (seen.has(value)) return undefined;
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			const out: unknown[] = [];
			for (let i = 0; i < value.length; i++) {
				const item = toJsonSafe(value[i], seen);
				out.push(item === undefined ? null : item);
			}
			return out;
		}
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) return undefined;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value)) {
			const item = toJsonSafe((value as Record<string, unknown>)[key], seen);
			if (item !== undefined) Object.defineProperty(out, key, { value: item, enumerable: true, configurable: true, writable: true });
		}
		return out;
	} finally {
		seen.delete(value);
	}
}

function toJsonRecord(value: unknown): Record<string, unknown> {
	const safe = toJsonSafe(value);
	return safe && typeof safe === "object" && !Array.isArray(safe) ? (safe as Record<string, unknown>) : {};
}

const HUB_OUTPUT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	properties: {
		text: { type: "string", required: true },
		details: { type: "json", required: true },
	},
} as const;

/**
 * Run one of the 7 hub tools by name with coordinator-side parameter object.
 * Never throws for domain refusals — returns refusal text in `text` (`isError: false`).
 * Only unexpected internal errors produce `isError: true`.
 */
export async function runHubTool(
	name: string,
	params: Record<string, unknown>,
	ctx: RunToolContext,
): Promise<RunToolResult> {
	const specs = getToolSpecs();
	const spec = specs.find((entry) => entry.name === name);
	if (!spec) {
		return {
			text: `Error: unknown external agent tool "${String(name)}". Known: ${specs.map((s) => s.name).join(", ")}`,
			details: { error: `unknown tool ${String(name)}` },
			isError: true,
		};
	}

	const shim: ToolExecutionShim = {
		cwd: ctx.cwd,
		ownerId: ctx.ownerId ?? UNOWNED_OWNER,
		sessionDir: ctx.sessionDir,
		sessionManager: { getSessionDir: () => ctx.sessionDir },
	};

	const onUpdate = ctx.onUpdate
		? (partial: ToolTextResult) => {
				try {
					const blocks: Array<{ type: string; text?: string }> = (partial.content ?? []).map((block) =>
						typeof block.text === "string" ? { type: block.type, text: block.text } : { type: block.type },
					);
					const payload: { content: Array<{ type: string; text?: string }>; details?: unknown } = { content: blocks };
					if (partial.details !== undefined) payload.details = toJsonSafe(partial.details);
					ctx.onUpdate?.(payload);
				} catch {
					/* consumer streaming callbacks must never break the hub */
				}
			}
		: undefined;

	try {
		const raw = await spec.execute(`hub-${randomUUID()}`, params ?? {}, ctx.signal, onUpdate, shim);
		const text = (raw.content ?? [])
			.map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
			.filter((part) => part.length > 0)
			.join("\n");
		const details = toJsonRecord(raw.details ?? {});
		const result: RunToolResult = { text, details, isError: false };

		if (name === "external_agent_status" && params && params.offset !== undefined) {
			const rawPage = details.page;
			if (rawPage && typeof rawPage === "object" && !Array.isArray(rawPage)) {
				const candidate = rawPage as Record<string, unknown>;
				if (typeof candidate.text === "string") {
					const page: { text: string; nextOffset?: number; eof: boolean } = {
						text: candidate.text,
						eof: Boolean(candidate.eof),
					};
					if (typeof candidate.nextOffset === "number" && Number.isFinite(candidate.nextOffset)) {
						page.nextOffset = candidate.nextOffset;
					}
					result.page = page;
				}
			}
		}
		return result;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return { text: `Error: ${message}`, details: { error: message }, isError: true };
	}
}

/** Build the 7 dsh `defineTool` definitions (no `guidance` field — host registers prompt guidance separately). */
export function createDshToolDefinitions(options: CreateDshToolOptions): ToolDefinition[] {
	const specs = getToolSpecs();
	return specs.map((spec: HubToolSpec) => {
		// All external_agent_* calls run under dsh's exclusive barrier: mutating dispatch
		// checks touch parent-owned state across awaits, and exclusive ordering also
		// keeps stop/steer/follow_up sequencing deterministic within one model step.
		const definition = defineTool({
			name: spec.name,
			description: spec.description,
			parameters: typeboxToParameterSpec(spec.parameters),
			output: {
				schema: HUB_OUTPUT_SCHEMA,
				render: (_args, value) => [{ type: "text", text: value.text }],
				presentationMeta: (_args, value) => value.details,
			},
			host: "independent",
			execute: async (args, exec) => {
				const result = await runHubTool(spec.name, args as unknown as Record<string, unknown>, options.resolveContext(exec));
				if (result.isError) throw new Error(result.text);
				return { text: result.text, details: result.details as never };
			},
		});
		return definition as ToolDefinition;
	});
}
