import test from "node:test";
import assert from "node:assert/strict";
import type { Task } from "../src/hub/shared.ts";
import type { UsageTotals } from "../src/meter.ts";
import type { RunToolContext } from "../src/platform/tool-runner.ts";
import { createFleetService } from "../src/platform/fleet-service.ts";

function makeTask(id: string, ownerId: string | undefined, over: Record<string, unknown> = {}): Task {
	return {
		id,
		ownerId,
		agent: "pi",
		task: `task ${id}`,
		cwd: "/work",
		mode: "readonly",
		state: "running",
		proc: null,
		transport: "persistent",
		sessionAlive: true,
		answerStartIndex: 0,
		startedAt: 1000,
		lastEventAt: Date.now() - 250,
		lastMeaningfulEventAt: Date.now() - 250,
		meaningfulIntervals: [],
		events: [{ kind: "message", text: "partial answer" }],
		stderr: "",
		exitCode: null,
		notify: "steer",
		notified: false,
		dispatch: {
			model: { requested: "model-req" },
			effort: { requested: "high" },
		},
		...over,
	} as unknown as Task;
}

function setup(initialTasks: Task[], totalsMap: Record<string, UsageTotals> = {}) {
	const tasks = new Map(initialTasks.map((t) => [t.id, t]));
	const hookTarget: { notifyFleet?: () => void } = { notifyFleet: undefined };
	const toolCalls: Array<{ name: string; params: Record<string, unknown>; ctx: RunToolContext }> = [];
	const closed: Task[] = [];
	const service = createFleetService({
		getTasks: () => tasks,
		getOwnedTask: (ownerId, taskId) => {
			const t = tasks.get(taskId);
			return t && t.ownerId === ownerId ? t : undefined;
		},
		runTool: async (name, params, ctx) => {
			toolCalls.push({ name, params, ctx });
			if (name === "external_agent_status") {
				return { text: `status ${String(params.taskId)}`, details: {}, page: { text: "slice", nextOffset: 99, eof: false } };
			}
			return { text: `ran ${name}`, details: {} };
		},
		closeIdleSession: (task) => {
			closed.push(task);
			return task.state !== "running";
		},
		meterTotalsFor: (taskId) => totalsMap[taskId],
		stallKindOf: () => "quiet",
		resolveCwd: () => "/work/session-cwd",
		fleetHookTarget: hookTarget,
		intervalMs: 25,
	});
	return { service, tasks, hookTarget, toolCalls, closed };
}

test("snapshot scopes tasks by owner, maps FleetTaskDto fields and sums usage totals", () => {
	const now = Date.now();
	const longAnswer = "a".repeat(5_000);
	const t1 = makeTask("t1", "s1", {
		state: "running",
		driver: { steerUnavailableReason: undefined, currentModel: "driver-model", contextWindow: 200_000, contextTokens: 1234 },
		events: [{ kind: "message", text: longAnswer }],
		verifyResult: { command: "npm test", exitCode: 0, outputTail: "ok", durationMs: 10 },
	});
	const t2 = makeTask("t2", "s1", {
		state: "done",
		sessionAlive: true,
		exitCode: 0,
		endedAt: now - 10,
		driver: undefined,
		events: [],
		brief: "brief title",
		worktree: { path: "/wt/1" },
	});
	const t3 = makeTask("t3", "s1", {
		state: "failed",
		sessionAlive: false,
		exitCode: 2,
		stderr: "x".repeat(500) + "END",
		events: [],
	});
	const other = makeTask("other", "s2");
	const legacyUnowned = makeTask("legacy", undefined);
	const refusalGhost = makeTask("ghost", "s1", { dispatched: false, state: "failed" });

	const { service } = setup(
		[t1, t2, t3, other, legacyUnowned, refusalGhost],
		{
			t1: { in: 100, out: 20, cached: 30, costUsd: 0.5, sources: ["pi"], samples: 1 },
			t2: { in: 50, out: 0, sources: ["pi"], samples: 1 },
		},
	);
	try {
		const snap = service.snapshot("s1");
		assert.equal(snap.sessionId, "s1");
		assert.deepEqual(snap.tasks.map((t) => t.id), ["t1", "t2", "t3"]);
		assert.equal(snap.totals.active, 1);
		assert.equal(snap.totals.idle, 1);
		assert.equal(snap.totals.ended, 1);
		assert.equal(snap.totals.in, 150);
		assert.equal(snap.totals.out, 20);
		assert.equal(snap.totals.cached, 30);
		assert.equal(snap.totals.costUsd, 0.5);

		const d1 = snap.tasks[0];
		assert.equal(d1.ownerId, "s1");
		assert.equal(d1.model, "driver-model");
		assert.equal(d1.effort, "high");
		assert.equal(d1.contextTokens, 1234);
		assert.equal(d1.contextWindow, 200_000);
		assert.equal(d1.steerable, true);
		assert.equal(d1.followUpable, false);
		assert.equal(d1.answerLength, 5_000);
		assert.equal(d1.previewText.length, 3_000);
		assert.equal(d1.stallKind, "quiet");
		assert.equal(d1.verification, "exit=0 npm test");
		assert.deepEqual(d1.usage, { in: 100, out: 20, cached: 30, costUsd: 0.5 });

		const d2 = snap.tasks[1];
		assert.equal(d2.model, "model-req");
		assert.equal(d2.task, "brief title");
		assert.equal(d2.steerable, false);
		assert.equal(d2.followUpable, true);
		assert.equal(d2.isolated, true);
		assert.equal(d2.worktreePath, "/wt/1");
		assert.deepEqual(d2.usage, { in: 50, out: 0 });

		const d3 = snap.tasks[2];
		assert.equal(d3.stderrTail?.endsWith("END"), true);
		assert.equal(d3.stderrTail?.length, 400);
		assert.equal(d3.followUpable, false);

		// Strict owner isolation: unowned task only shows for owner key "unowned".
		const unownedSnap = service.snapshot("unowned");
		assert.deepEqual(unownedSnap.tasks.map((t) => t.id), ["legacy"]);
		const s2Snap = service.snapshot("s2");
		assert.deepEqual(s2Snap.tasks.map((t) => t.id), ["other"]);
		assert.equal(s2Snap.totals.in, undefined, "absent usage stays undefined rather than 0");
		assert.equal(s2Snap.tasks[0].usage, undefined);

		const next = service.snapshot("s1");
		assert.ok(next.revision > snap.revision, "revision increases monotonically");
	} finally {
		service.dispose();
	}
});

test("running task with no answer falls back to recent event preview", () => {
	const t = makeTask("t1", "s1", {
		events: [
			{ kind: "tool", text: "step one" },
			{ kind: "tool", text: "step two" },
			{ kind: "tool", text: "step three" },
		],
	});
	const { service } = setup([t]);
	try {
		const snap = service.snapshot("s1");
		assert.equal(snap.tasks[0].previewText, "step one\nstep two\nstep three");
		assert.equal(snap.tasks[0].answerLength, 0);
	} finally {
		service.dispose();
	}
});

test("subscribe pushes on hub notify and interval, stops interval and restores hook on last unsubscribe/dispose", async () => {
	const prevOnTarget = () => {};
	const t = makeTask("t1", "s1");
	const tasks = new Map([[t.id, t]]);
	const hookTarget: { notifyFleet?: () => void } = { notifyFleet: prevOnTarget };
	let prevCalled = 0;
	const priorHook = () => {
		prevCalled++;
		prevOnTarget();
	};
	hookTarget.notifyFleet = priorHook;

	const service = createFleetService({
		getTasks: () => tasks,
		getOwnedTask: () => undefined,
		runTool: async () => ({ text: "", details: {} }),
		closeIdleSession: () => true,
		fleetHookTarget: hookTarget,
		intervalMs: 20,
	});

	try {
		const snaps: number[] = [];
		const otherSessionSnaps: number[] = [];
		const off = service.subscribe("s1", (snap) => snaps.push(snap.revision));
		const offOther = service.onChange("s2", (snap) => otherSessionSnaps.push(snap.revision));
		assert.equal(service.subscriberCount(), 2);

		const chained = hookTarget.notifyFleet;
		assert.notEqual(chained, prevOnTarget);
		chained?.();
		assert.equal(prevCalled, 1, "previous notifyFleet hook chained");
		assert.ok(snaps.length >= 1, "hub notify emitted to s1 subscriber");
		assert.ok(otherSessionSnaps.length >= 1, "hub notify emitted to s2 subscriber");

		const beforeInterval = snaps.length;
		await new Promise((r) => setTimeout(r, 70));
		assert.ok(snaps.length > beforeInterval, "interval keeps emitting while subscribed");

		off();
		assert.equal(service.subscriberCount(), 1, "other subscriber still keeps interval alive");
		offOther();
		assert.equal(service.subscriberCount(), 0);

		const settledCount = snaps.length;
		await new Promise((r) => setTimeout(r, 60));
		assert.equal(snaps.length, settledCount, "no emissions after last unsubscribe (interval cleared)");

		const extraOff = service.subscribe("s1", () => {});
		assert.equal(service.subscriberCount(), 1);
		extraOff();
		service.dispose();
		assert.equal(hookTarget.notifyFleet, priorHook, "dispose restores chained previous notifyFleet");
	} finally {
		service.dispose();
	}
});

test("dispose restores previous notifyFleet callback", () => {
	const hookTarget: { notifyFleet?: () => void } = {};
	const prev = () => {};
	hookTarget.notifyFleet = prev;
	const service = createFleetService({
		getTasks: () => [],
		getOwnedTask: () => undefined,
		runTool: async () => ({ text: "", details: {} }),
		closeIdleSession: () => true,
		fleetHookTarget: hookTarget,
	});
	assert.notEqual(hookTarget.notifyFleet, prev);
	service.dispose();
	assert.equal(hookTarget.notifyFleet, prev);
});

test("action routes ops to runTool with session owner and message param, maps close/status/refresh", async () => {
	const tRunning = makeTask("t-run", "s1", { state: "running" });
	const tIdle = makeTask("t-idle", "s1", { state: "done", sessionAlive: true });
	const { service, toolCalls, closed } = setup([tRunning, tIdle]);
	try {
		const received: number[] = [];
		const off = service.subscribe("s1", (snap) => received.push(snap.revision));

		const steer = await service.action({ sessionId: "s1", op: "steer", taskId: "t-run", text: "go left" });
		assert.equal(steer.ok, true);
		assert.equal(toolCalls[0].name, "external_agent_steer");
		assert.deepEqual(toolCalls[0].params, { taskId: "t-run", message: "go left" });
		assert.equal(toolCalls[0].ctx.ownerId, "s1");
		assert.equal(toolCalls[0].ctx.cwd, "/work/session-cwd");
		assert.equal(toolCalls[0].ctx.signal, undefined);
		assert.ok(received.length >= 1, "subscriber notified immediately after mutating action");

		const fu = await service.action({ sessionId: "s1", op: "followUp", taskId: "t-idle", text: "next turn please" });
		assert.equal(fu.ok, true);
		assert.equal(toolCalls[1].name, "external_agent_follow_up");
		assert.deepEqual(toolCalls[1].params, { taskId: "t-idle", message: "next turn please" });

		await service.action({ sessionId: "s1", op: "stop", taskId: "t-run" });
		assert.deepEqual(toolCalls[2].params, { taskId: "t-run" });
		await service.action({ sessionId: "s1", op: "stop", all: true });
		assert.deepEqual(toolCalls[3].params, { all: true });

		const closeOk = await service.action({ sessionId: "s1", op: "close", taskId: "t-idle" });
		assert.equal(closeOk.ok, true);
		assert.equal(closed.length, 1);

		const closeRunning = await service.action({ sessionId: "s1", op: "close", taskId: "t-run" });
		assert.equal(closeRunning.ok, false);

		const closeOther = await service.action({ sessionId: "s1", op: "close", taskId: "not-mine" });
		assert.deepEqual(closeOther, { ok: false, error: "Task not found" });

		const st = await service.action({ sessionId: "s1", op: "status", taskId: "t-run", offset: 120 });
		assert.equal(st.ok, true);
		assert.deepEqual(toolCalls.at(-1)?.params, { taskId: "t-run", offset: 120 });
		assert.deepEqual(st.page, { text: "slice", nextOffset: 99, eof: false });

		const beforeRefresh = received.length;
		const refresh = await service.action({ sessionId: "s1", op: "refresh" });
		assert.deepEqual(refresh, { ok: true });
		assert.equal(received.length, beforeRefresh + 1);

		assert.equal((await service.action({ sessionId: "", op: "refresh" })).ok, false);
		assert.equal((await service.action({ sessionId: "s1", op: "steer", taskId: "t-run", text: " " })).ok, false);
		assert.equal(
			(await service.action({ sessionId: "s1", op: "nope" } as never)).ok,
			false,
		);
		off();
	} finally {
		service.dispose();
	}
});
