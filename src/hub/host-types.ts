/**
 * Minimal host shapes used by ported hub files in place of pi-coding-agent types.
 */

export interface ToolTextContent {
	type: "text";
	text: string;
	[key: string]: unknown;
}

export interface ToolTextResult<T = Record<string, unknown>> {
	content: ToolTextContent[];
	details?: T;
}

/** pi-style execution context shim assembled per tool call by our bridge. */
export interface ToolExecutionShim {
	cwd: string;
	/** Owning dsh session/agent id; defaults to UNOWNED_OWNER when omitted. */
	ownerId?: string;
	/** Per-owner durable session directory for archives/board defaults. */
	sessionDir?: string;
	sessionManager?: { getSessionDir(): string | null | undefined };
	modelRegistry?: { getAvailable?(): Array<{ id: string; name?: string; provider: string }> };
}

/** pi-style tool definition shape produced by ported src/hub/tools.ts (renderers omitted). */
export interface HubToolSpec {
	name: string;
	label?: string;
	description: string;
	/** TypeBox/JSON Schema object root (converted to dsh ParameterSchemaSpec by C1). */
	parameters: Record<string, unknown>;
	promptSnippet?: string;
	promptGuidelines?: string[];
	execute(
		toolCallId: string,
		params: Record<string, unknown>,
		signal: AbortSignal | undefined,
		onUpdate: ((partial: ToolTextResult) => void) | undefined,
		ctx: ToolExecutionShim,
	): Promise<ToolTextResult> | ToolTextResult;
}

/** Subset of host messaging interface registry.ts uses for push notifications. */
export interface HubHostBridge {
	sendMessage(
		message: { customType: "external-agent"; content: string; display: boolean; details?: Record<string, unknown> },
		options: { deliverAs: "steer" | "followUp" | "nextTurn"; triggerTurn: boolean },
	): void;
}
