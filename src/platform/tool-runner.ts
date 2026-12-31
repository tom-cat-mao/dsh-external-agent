/**
 * Bridge contract between ported hub tool logic (src/hub/tools.ts) and the dsh
 * tool registry / host UI / slash commands. C1 implements both functions here;
 * C3 (plugin/HTTP/commands) and C5 (budget tests) import these exact signatures.
 */

import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";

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
 * Run one of the 7 hub tools by name with coordinator-side parameter object.
 * Never throws for domain refusals — returns refusal text in `text`.
 */
export async function runHubTool(
	name: string,
	params: Record<string, unknown>,
	ctx: RunToolContext,
): Promise<RunToolResult> {
	void name;
	void params;
	void ctx;
	throw new Error("dsh-external-agent scaffold stub: implement in src/platform/tool-runner.ts");
}

/** Build the 7 dsh `defineTool` definitions (no `guidance` field — host registers prompt guidance separately). */
export function createDshToolDefinitions(options: CreateDshToolOptions): ToolDefinition[] {
	void options;
	return [];
}
