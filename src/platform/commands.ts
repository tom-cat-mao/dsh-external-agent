import type { Context } from "@deepseek-ai/cordis";
import type { CommandDefinition, CommandResult } from "@deepseek-ai/dsh-commands";
import type { MeterSnapshot } from "../meter.ts";
import type { Task } from "../hub/shared.ts";
import type { RunToolContext, RunToolResult } from "./tool-runner.ts";
import { UNOWNED_OWNER_ID, resolveSessionCwd, sessionDirForOwner } from "./host-bridge.ts";

export const EXTERNAL_AGENTS_USAGE =
	"Usage: /external-agents [list | status <taskId> | stop <taskId|all> | steer <taskId> <text> | follow-up <taskId> <text> | close <taskId>]";

export interface ExternalCommandsDeps {
	ctx: Context;
	runTool: (name: string, params: Record<string, unknown>, ctx: RunToolContext) => Promise<RunToolResult>;
	getOwnedTask: (ownerId: string, taskId: string) => Task | undefined;
	closeIdleSession: (task: Task) => boolean;
	formatMeter: (snapshot: MeterSnapshot) => string;
	meterSnapshot: () => MeterSnapshot;
	resolveCwd?: (agent: unknown) => string;
	sessionDirForOwner?: (ownerId: string) => string;
}

function splitHeadRest(input: string): { head: string; rest: string } {
	const trimmed = input.trim();
	if (!trimmed) return { head: "", rest: "" };
	const m = /\s+/.exec(trimmed);
	if (!m || m.index === undefined) return { head: trimmed, rest: "" };
	return {
		head: trimmed.slice(0, m.index),
		rest: trimmed.slice(m.index).trim(),
	};
}

export function registerExternalCommands(deps: ExternalCommandsDeps): () => void {
	const { ctx } = deps;
	const disposers: Array<() => unknown> = [];

	const buildRunContext = (invocation: { agent?: unknown; signal?: AbortSignal }): RunToolContext => {
		const rawId = (invocation.agent as { id?: unknown } | undefined)?.id;
		const ownerId = rawId !== undefined && rawId !== null ? String(rawId) : UNOWNED_OWNER_ID;
		const cwd = deps.resolveCwd
			? deps.resolveCwd(invocation.agent)
			: resolveSessionCwd(ctx, invocation.agent);
		const sessionDir = (deps.sessionDirForOwner ?? sessionDirForOwner)(ownerId);
		return { ownerId, cwd, sessionDir, signal: invocation.signal };
	};

	const runToolCommand = async (
		invocation: { agent?: unknown; signal?: AbortSignal },
		name: string,
		params: Record<string, unknown>,
	): Promise<CommandResult> => {
		const res = await deps.runTool(name, params, buildRunContext(invocation));
		const text = res.text && res.text.trim() !== "" ? res.text : res.isError ? `${name} failed` : "Done.";
		return { kind: res.isError ? "error" : "success", text };
	};

	const handleAgents = async (invocation: {
		rawInput: string;
		agent?: unknown;
		signal?: AbortSignal;
	}): Promise<CommandResult> => {
		try {
			const raw = (invocation.rawInput ?? "").trim();
			if (raw === "" || raw.toLowerCase() === "list") {
				return await runToolCommand(invocation, "external_agent_status", {});
			}
			const { head, rest } = splitHeadRest(raw);
			const sub = head.toLowerCase();

			switch (sub) {
				case "status": {
					const taskId = splitHeadRest(rest).head;
					if (!taskId) return { kind: "error", text: EXTERNAL_AGENTS_USAGE };
					return await runToolCommand(invocation, "external_agent_status", { taskId });
				}
				case "stop": {
					const target = rest.trim();
					if (!target) return { kind: "error", text: EXTERNAL_AGENTS_USAGE };
					const params = target.toLowerCase() === "all" ? { all: true } : { taskId: target };
					return await runToolCommand(invocation, "external_agent_stop", params);
				}
				case "steer": {
					const { head: taskId, rest: message } = splitHeadRest(rest);
					if (!taskId || !message) return { kind: "error", text: EXTERNAL_AGENTS_USAGE };
					return await runToolCommand(invocation, "external_agent_steer", { taskId, message });
				}
				case "follow-up":
				case "followup": {
					const { head: taskId, rest: message } = splitHeadRest(rest);
					if (!taskId || !message) return { kind: "error", text: EXTERNAL_AGENTS_USAGE };
					return await runToolCommand(invocation, "external_agent_follow_up", { taskId, message });
				}
				case "close": {
					const taskId = splitHeadRest(rest).head;
					if (!taskId) return { kind: "error", text: EXTERNAL_AGENTS_USAGE };
					const ownerId = buildRunContext(invocation).ownerId;
					const task = deps.getOwnedTask(ownerId, taskId);
					if (!task) {
						return { kind: "error", text: `Task not found in this session: ${taskId}` };
					}
					const closed = deps.closeIdleSession(task);
					return closed
						? { kind: "success", text: `Closed idle external agent session ${taskId}.` }
						: {
								kind: "error",
								text: `Session ${taskId} cannot be closed now (still running, already closed, or not a live persistent session).`,
							};
				}
				default:
					return { kind: "error", text: EXTERNAL_AGENTS_USAGE };
			}
		} catch (err) {
			return { kind: "error", text: String((err as Error)?.message ?? err) || "external-agents command failed" };
		}
	};

	const handleStats = async (): Promise<CommandResult> => {
		try {
			return { kind: "success", text: deps.formatMeter(deps.meterSnapshot()) };
		} catch (err) {
			return { kind: "error", text: String((err as Error)?.message ?? err) || "external-agent-stats failed" };
		}
	};

	const agentsDef: CommandDefinition = {
		name: "external-agents",
		description:
			"External agent fleet: list, status <taskId>, stop <taskId|all>, steer <taskId> <text>, follow-up <taskId> <text>, close <taskId>",
		input: {
			hint: "list | status <id> | stop <id|all> | steer <id> <text> | follow-up <id> <text> | close <id>",
		},
		handler: (invocation) => handleAgents(invocation),
	};

	const statsDef: CommandDefinition = {
		name: "external-agent-stats",
		description: "Show external agent dispatch, refusal, and token/cost meter totals for this host.",
		input: { hint: "[show meter stats]" },
		handler: () => handleStats(),
	};

	try {
		const d1 = ctx.commands.register(agentsDef);
		if (typeof d1 === "function") disposers.push(d1);
		const d2 = ctx.commands.register(statsDef);
		if (typeof d2 === "function") disposers.push(d2);
	} catch (err) {
		for (const d of disposers.splice(0).reverse()) {
			try {
				d();
			} catch {
				// Best-effort rollback.
			}
		}
		throw err;
	}

	return () => {
		for (const d of disposers.splice(0).reverse()) {
			try {
				d();
			} catch {
				// Disposers must not block one another.
			}
		}
	};
}
