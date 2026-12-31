import type { Context } from "@deepseek-ai/cordis";
import {
	answerOf,
	type Task,
} from "../hub/shared.ts";
import {
	meter as hubMeter,
	stallKind as hubStallKind,
	taskRegistry as hubTaskRegistry,
} from "../hub/registry.ts";
import type { UsageTotals } from "../meter.ts";
import type {
	FleetActionRequest,
	FleetActionResponse,
	FleetSnapshotDto,
	FleetTaskDto,
	FleetTotalsDto,
	FleetUsageDto,
} from "../ui-types.ts";
import type { RunToolContext, RunToolResult } from "./tool-runner.ts";
import { UNOWNED_OWNER_ID, getAgentById, resolveSessionCwd, sessionDirForOwner } from "./host-bridge.ts";

export type RunToolFn = (
	name: string,
	params: Record<string, unknown>,
	ctx: RunToolContext,
) => Promise<RunToolResult>;

export interface FleetServiceDeps {
	ctx?: Context;
	getTasks: () => Iterable<Task> | Map<string, Task>;
	getOwnedTask: (ownerId: string, taskId: string) => Task | undefined;
	runTool: RunToolFn;
	closeIdleSession: (task: Task) => boolean;
	stopTask?: (task: Task) => boolean;
	stallKindOf?: (task: Task, now: number) => "quiet" | "struggling" | null;
	meterTotalsFor?: (taskId: string) => UsageTotals | undefined;
	resolveCwd?: (sessionId: string) => string;
	sessionDirForOwner?: (ownerId: string) => string;
	intervalMs?: number;
	fleetHookTarget?: { notifyFleet?: () => void };
	onHubNotify?: (notify: () => void) => (() => void) | void;
}

export interface FleetService {
	snapshot(sessionId: string): FleetSnapshotDto;
	subscribe(sessionId: string, listener: (snapshot: FleetSnapshotDto) => void): () => void;
	onChange(sessionId: string, listener: (snapshot: FleetSnapshotDto) => void): () => void;
	emit(sessionId: string): void;
	emitAll(): void;
	subscriberCount(): number;
	action(body: FleetActionRequest): Promise<FleetActionResponse>;
	dispose(): void;
}

const KNOWN_OPS = new Set(["steer", "followUp", "stop", "close", "status", "refresh"]);

function safeAnswer(task: Task): string {
	try {
		return answerOf(task) || "";
	} catch {
		return "";
	}
}

function safeStallKind(task: Task, now: number, fn?: (t: Task, now: number) => "quiet" | "struggling" | null): "quiet" | "struggling" | null {
	try {
		return fn ? fn(task, now) : hubStallKind(task, now);
	} catch {
		return null;
	}
}

function buildUsage(totals: UsageTotals | undefined): FleetUsageDto | undefined {
	if (!totals) return undefined;
	const usage: FleetUsageDto = {};
	if (typeof totals.in === "number") usage.in = totals.in;
	if (typeof totals.out === "number") usage.out = totals.out;
	if (typeof totals.cached === "number") usage.cached = totals.cached;
	if (typeof totals.costUsd === "number") usage.costUsd = totals.costUsd;
	return Object.keys(usage).length > 0 ? usage : undefined;
}

function previewForTask(task: Task, fullAnswer: string): string {
	if (fullAnswer) return fullAnswer.length > 3_000 ? fullAnswer.slice(-3_000) : fullAnswer;
	const events = Array.isArray(task.events) ? task.events.slice(-3) : [];
	const texts = events
		.map((e) => (e && typeof e.text === "string" ? e.text.trim() : ""))
		.filter((t) => t !== "");
	const joined = texts.join("\n");
	return joined.length > 3_000 ? joined.slice(-3_000) : joined;
}

function verificationText(task: Task): string | undefined {
	const v = task.verifyResult;
	if (!v) return undefined;
	return (
		`exit=${v.exitCode ?? "null"}` +
		(v.skipped ? ` skipped:${v.skipped}` : "") +
		` ${v.command}`
	);
}

export function createFleetService(deps: FleetServiceDeps): FleetService {
	const subscribers = new Map<string, Set<(snapshot: FleetSnapshotDto) => void>>();
	const intervalMs = deps.intervalMs ?? 2_000;
	let timer: ReturnType<typeof setInterval> | undefined;
	let revision = 0;
	let disposed = false;
	const hookTarget = deps.fleetHookTarget ?? hubTaskRegistry;
	const prevNotifyFleet = hookTarget.notifyFleet;

	const totalsForTask = (taskId: string): UsageTotals | undefined => {
		try {
			return deps.meterTotalsFor ? deps.meterTotalsFor(taskId) : hubMeter.totalsFor(taskId);
		} catch {
			return undefined;
		}
	};

	const subscriberCount = (): number => {
		let n = 0;
		for (const set of subscribers.values()) n += set.size;
		return n;
	};

	const stopTimerIfIdle = (): void => {
		if (timer !== undefined && subscriberCount() === 0) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	const emit = (sessionId: string): void => {
		const set = subscribers.get(sessionId);
		if (!set || set.size === 0) return;
		const snap = service.snapshot(sessionId);
		for (const listener of [...set]) {
			try {
				listener(snap);
			} catch {
				// One broken listener must not starve the rest.
			}
		}
	};

	const emitAll = (): void => {
		for (const sessionId of [...subscribers.keys()]) emit(sessionId);
	};

	const chainedNotifyFleet = (): void => {
		try {
			prevNotifyFleet?.();
		} catch {
			// Preserve prior behavior without blocking SSE fan-out.
		}
		if (!disposed) emitAll();
	};

	hookTarget.notifyFleet = chainedNotifyFleet;

	let offExtraNotify: (() => void) | undefined;
	if (deps.onHubNotify) {
		try {
			const off = deps.onHubNotify(emitAll);
			if (typeof off === "function") offExtraNotify = off;
		} catch {
			// Extra notification source is optional.
		}
	}

	const service: FleetService = {
		snapshot(sessionId: string): FleetSnapshotDto {
			const now = Date.now();
			const raw = deps.getTasks();
			const allTasks: Task[] = raw instanceof Map ? [...raw.values()] : [...raw];
			const tasks: FleetTaskDto[] = [];
			let active = 0;
			let idle = 0;
			let ended = 0;
			let sumIn: number | undefined;
			let sumOut: number | undefined;
			let sumCached: number | undefined;
			let sumCost: number | undefined;

			for (const task of allTasks) {
				const ownerId = task.ownerId ?? UNOWNED_OWNER_ID;
				if (ownerId !== sessionId) continue;
				if (task.dispatched === false && task.state !== "running") continue;

				if (task.state === "running") active++;
				else if (task.sessionAlive) idle++;
				else ended++;

				const u = totalsForTask(task.id);
				const usage = buildUsage(u);
				if (usage?.in !== undefined) sumIn = (sumIn ?? 0) + usage.in;
				if (usage?.out !== undefined) sumOut = (sumOut ?? 0) + usage.out;
				if (usage?.cached !== undefined) sumCached = (sumCached ?? 0) + usage.cached;
				if (usage?.costUsd !== undefined) sumCost = (sumCost ?? 0) + usage.costUsd;

				const fullAnswer = safeAnswer(task);
				const model = task.observedModel ?? task.driver?.currentModel ?? task.dispatch?.model?.requested;
				const effort = task.dispatch?.effort?.requested;
				const statusLine =
					`${task.state}` +
					(task.exitCode !== null && task.exitCode !== undefined ? ` (exit ${task.exitCode})` : "") +
					(task.worktree ? " · worktree" : "");
				const stderrTail =
					task.state === "failed" && task.stderr && task.stderr.trim() !== ""
						? task.stderr.slice(-400)
						: undefined;
				const turnCount =
					task.archives?.length ??
					(task.state === "done" || task.state === "failed" || task.state === "stopped" ? 1 : 0);

				const dto: FleetTaskDto = {
					id: task.id,
					ownerId,
					agent: String(task.agent),
					task: task.brief ?? task.task,
					cwd: task.cwd,
					mode: String(task.mode),
					...(model !== undefined ? { model } : {}),
					...(effort !== undefined ? { effort } : {}),
					state: task.state,
					notify: String(task.notify),
					startedAt: task.startedAt,
					...(task.endedAt !== undefined ? { endedAt: task.endedAt } : {}),
					quietForMs:
						typeof task.lastEventAt === "number" ? Math.max(0, now - task.lastEventAt) : 0,
					stallKind: safeStallKind(task, now, deps.stallKindOf),
					...(task.contextTokens !== undefined || task.driver?.contextTokens !== undefined
						? { contextTokens: task.contextTokens ?? task.driver?.contextTokens }
						: {}),
					...(task.driver?.contextWindow !== undefined
						? { contextWindow: task.driver.contextWindow }
						: {}),
					...(usage ? { usage } : {}),
					...(task.templateLabel !== undefined ? { template: task.templateLabel } : {}),
					isolated: Boolean(task.worktree),
					...(task.worktree?.path !== undefined ? { worktreePath: task.worktree.path } : {}),
					sessionAlive: Boolean(task.sessionAlive),
					steerable: Boolean(
						task.state === "running" && task.driver && !task.driver.steerUnavailableReason,
					),
					followUpable: Boolean(task.sessionAlive) && task.state !== "running",
					statusLine,
					previewText: previewForTask(task, fullAnswer),
					answerLength: fullAnswer.length,
					...(stderrTail !== undefined ? { stderrTail } : {}),
					...(task.spawnError !== undefined ? { error: task.spawnError } : {}),
					...(verificationText(task) !== undefined ? { verification: verificationText(task) } : {}),
					turnCount,
				};
				tasks.push(dto);
			}

			const totals: FleetTotalsDto = { active, idle, ended };
			if (sumIn !== undefined) totals.in = sumIn;
			if (sumOut !== undefined) totals.out = sumOut;
			if (sumCached !== undefined) totals.cached = sumCached;
			if (sumCost !== undefined) totals.costUsd = sumCost;

			revision += 1;
			return {
				revision,
				sessionId,
				serverTime: now,
				tasks,
				totals,
			};
		},

		subscribe(sessionId: string, listener: (snapshot: FleetSnapshotDto) => void): () => void {
			let set = subscribers.get(sessionId);
			if (!set) {
				set = new Set();
				subscribers.set(sessionId, set);
			}
			set.add(listener);
			if (timer === undefined && intervalMs > 0 && subscriberCount() > 0) {
				timer = setInterval(() => {
					if (!disposed) emitAll();
				}, intervalMs);
				timer.unref?.();
			}
			let active = true;
			return () => {
				if (!active) return;
				active = false;
				const current = subscribers.get(sessionId);
				if (current) {
					current.delete(listener);
					if (current.size === 0) subscribers.delete(sessionId);
				}
				stopTimerIfIdle();
			};
		},

		onChange(sessionId: string, listener: (snapshot: FleetSnapshotDto) => void): () => void {
			return service.subscribe(sessionId, listener);
		},

		emit,
		emitAll,
		subscriberCount,

		async action(body: FleetActionRequest): Promise<FleetActionResponse> {
			try {
				if (!body || typeof body !== "object") return { ok: false, error: "action body must be an object" };
				const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
				if (!sessionId) return { ok: false, error: "sessionId is required" };
				if (typeof body.op !== "string" || !KNOWN_OPS.has(body.op)) {
					return { ok: false, error: `unknown op: ${String((body as { op?: unknown }).op)}` };
				}
				const ownerId = sessionId;
				let cwd = process.cwd();
				try {
					if (deps.resolveCwd) cwd = deps.resolveCwd(sessionId);
					else {
						const agent = deps.ctx ? getAgentById(deps.ctx, sessionId) : undefined;
						cwd = agent ? resolveSessionCwd(deps.ctx, agent) : process.cwd();
					}
				} catch {
					cwd = process.cwd();
				}
				const runCtx: RunToolContext = {
					ownerId,
					cwd,
					sessionDir: (deps.sessionDirForOwner ?? sessionDirForOwner)(ownerId),
					signal: undefined,
				};

				let res: FleetActionResponse;
				switch (body.op) {
					case "steer": {
						if (typeof body.taskId !== "string" || !body.taskId.trim()) {
							return { ok: false, error: "taskId is required" };
						}
						if (typeof body.text !== "string" || !body.text.trim()) {
							return { ok: false, error: "text is required" };
						}
						const r = await deps.runTool(
							"external_agent_steer",
							{ taskId: body.taskId, message: body.text },
							runCtx,
						);
						const ok = !r.isError && !r.details?.error && r.details?.steered !== false;
						res = ok
							? { ok: true, text: r.text }
							: { ok: false, text: r.text, error: r.text || "steer refused" };
						break;
					}
					case "followUp": {
						if (typeof body.taskId !== "string" || !body.taskId.trim()) {
							return { ok: false, error: "taskId is required" };
						}
						if (typeof body.text !== "string" || !body.text.trim()) {
							return { ok: false, error: "text is required" };
						}
						const r = await deps.runTool(
							"external_agent_follow_up",
							{ taskId: body.taskId, message: body.text },
							runCtx,
						);
						const ok = !r.isError && !r.details?.error && r.details?.continued !== false;
						res = ok
							? { ok: true, text: r.text }
							: { ok: false, text: r.text, error: r.text || "follow-up refused" };
						break;
					}
					case "stop": {
						if (!body.all && (typeof body.taskId !== "string" || !body.taskId)) {
							return { ok: false, error: "taskId or all is required" };
						}
						const params = body.all ? { all: true } : { taskId: body.taskId ?? "" };
						const r = await deps.runTool("external_agent_stop", params, runCtx);
						const ok = !r.isError && !r.details?.error;
						res = ok
							? { ok: true, text: r.text }
							: { ok: false, text: r.text, error: r.text || "stop failed" };
						break;
					}
					case "close": {
						if (typeof body.taskId !== "string" || !body.taskId) {
							return { ok: false, error: "taskId is required" };
						}
						const task = deps.getOwnedTask(sessionId, body.taskId);
						if (!task) {
							res = { ok: false, error: "Task not found" };
							break;
						}
						const closed = deps.closeIdleSession(task);
						res = closed
							? { ok: true, text: "Closed idle session" }
							: {
									ok: false,
									text: "Session not idle or already closed",
									error: "Session not idle or already closed",
								};
						break;
					}
					case "status": {
						if (typeof body.taskId !== "string" || !body.taskId) {
							return { ok: false, error: "taskId is required" };
						}
						const params: Record<string, unknown> = { taskId: body.taskId };
						if (typeof body.offset === "number") params.offset = body.offset;
						const r = await deps.runTool("external_agent_status", params, runCtx);
						res = {
							ok: !r.isError,
							text: r.text,
							page: r.page ?? { text: r.text, eof: true },
							...(r.isError ? { error: r.text } : {}),
						};
						break;
					}
					case "refresh": {
						emit(sessionId);
						return { ok: true };
					}
				}

				emit(sessionId);
				return res;
			} catch (err) {
				return { ok: false, error: String((err as Error)?.message ?? err) };
			}
		},

		dispose(): void {
			if (disposed) return;
			disposed = true;
			if (timer !== undefined) {
				clearInterval(timer);
				timer = undefined;
			}
			subscribers.clear();
			if (hookTarget.notifyFleet === chainedNotifyFleet) {
				hookTarget.notifyFleet = prevNotifyFleet;
			}
			if (offExtraNotify) {
				try {
					offExtraNotify();
				} catch {
					// Ignore cleanup errors.
				}
				offExtraNotify = undefined;
			}
		},
	};

	if (deps.ctx && typeof deps.ctx.effect === "function") {
		deps.ctx.effect(() => () => service.dispose(), "dsh-external-agent: fleet service");
	}

	return service;
}
