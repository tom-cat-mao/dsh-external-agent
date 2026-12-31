/**
 * Pure JSON types shared by the host plugin (fleet HTTP/SSE routes and tool
 * metadata) and the Web client bundle. Zero Node imports allowed here.
 */

export const EXTERNAL_AGENT_TOOL_NAMES = [
	"external_agent_start",
	"external_agent_status",
	"external_agent_wait",
	"external_agent_compare",
	"external_agent_steer",
	"external_agent_follow_up",
	"external_agent_stop",
] as const;

export type ExternalAgentToolName = (typeof EXTERNAL_AGENT_TOOL_NAMES)[number];

/** Tools that stay visible while lazy activation parks the other four. */
export const ALWAYS_ON_TOOL_NAMES = [
	"external_agent_start",
	"external_agent_status",
	"external_agent_stop",
] as const;

/** Tools added per agent after its first real dispatch (or skill/restore policy). */
export const LAZY_TOOL_NAMES = [
	"external_agent_wait",
	"external_agent_compare",
	"external_agent_steer",
	"external_agent_follow_up",
] as const;

export interface FleetUsageDto {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
}

export interface FleetTaskDto {
	id: string;
	ownerId: string;
	agent: string;
	task: string;
	cwd: string;
	mode: string;
	model?: string;
	effort?: string;
	state: string;
	notify: string;
	startedAt: number;
	endedAt?: number;
	/** Milliseconds since last parsed event (server computed). */
	quietForMs: number;
	stallKind?: "quiet" | "struggling" | null;
	contextTokens?: number;
	contextWindow?: number;
	usage?: FleetUsageDto;
	template?: string;
	isolated: boolean;
	worktreePath?: string;
	sessionAlive: boolean;
	steerable: boolean;
	followUpable: boolean;
	/** One-line state/summary line. */
	statusLine: string;
	/** Bounded latest answer or recent activity preview (plain text). */
	previewText: string;
	/** Total characters of the full current answer if known (for paging). */
	answerLength: number;
	stderrTail?: string;
	error?: string;
	verification?: string;
	turnCount: number;
}

export interface FleetTotalsDto {
	active: number;
	idle: number;
	ended: number;
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
}

export interface FleetSnapshotDto {
	revision: number;
	sessionId: string;
	serverTime: number;
	tasks: FleetTaskDto[];
	totals: FleetTotalsDto;
}

export type FleetActionRequest = {
	sessionId: string;
} & (
	| { op: "steer"; taskId: string; text: string }
	| { op: "followUp"; taskId: string; text: string }
	| { op: "stop"; taskId?: string; all?: boolean }
	| { op: "close"; taskId: string }
	| { op: "status"; taskId: string; offset?: number }
	| { op: "refresh" }
);

export interface FleetActionResponse {
	ok: boolean;
	text?: string;
	page?: { text: string; nextOffset?: number; eof: boolean };
	error?: string;
}
