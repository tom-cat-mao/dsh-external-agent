import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { AgentEvent } from "../src/adapters.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import type { SessionDriver, SessionStartInput, SteerResult, TurnOutcome } from "../src/drivers/index.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import type { HubHostBridge } from "../src/hub/host-types.ts";
import { registerOwnerBridge, retryPendingNotifications, scanWatchdogs, shutdownHub, startTask, taskRegistry } from "../src/hub/registry.ts";
import { stallClock, type NotifyMode, type Task } from "../src/hub/shared.ts";

const TMP_BASE = "/Users/tomcat/dsh-work/dsh-external-agent/.dev/test-tmp";
const tempDirs: string[] = [];
const restores: Array<() => void> = [];
const originalClockNow = stallClock.now;

type Sent = {
	message: { customType: "external-agent"; content: string; display: boolean; details?: Record<string, unknown> };
	options: { deliverAs: string; triggerTurn: boolean };
};

function makeBridge() {
	const sent: Sent[] = [];
	const bridge: HubHostBridge = { sendMessage(message, options) { sent.push({ message, options }); } };
	return { bridge, sent };
}

function tempDir(label: string): string {
	mkdirSync(TMP_BASE, { recursive: true });
	const d = mkdtempSync(path.join(TMP_BASE, `c1-${label}-`));
	tempDirs.push(d);
	return d;
}

class FakeDriver implements SessionDriver {
	argv = ["fake"];
	cwdForwardedToCli = true;
	stderr = "";
	alive = true;
	private ev: Array<(e: AgentEvent) => void> = [];
	private end: Array<(o: TurnOutcome) => void> = [];
	buildArgv(_i: SessionStartInput) { return ["fake"]; }
	async start(_i: SessionStartInput) {}
	async steer(_m: string): Promise<SteerResult> { return { accepted: true }; }
	async followUp(_m: string) {}
	async cancel() {}
	kill() { this.alive = false; }
	onEvent(cb: (e: AgentEvent) => void) { this.ev.push(cb); }
	onTurnEnd(cb: (o: TurnOutcome) => void) { this.end.push(cb); }
	onExit(_cb: (c: number | null) => void) {}
	finish(text: string) {
		for (const cb of this.ev) cb({ kind: "message", text });
		for (const cb of this.end) cb({ status: "done" });
	}
}

afterEach(() => {
	shutdownHub();
	stallClock.now = originalClockNow;
	while (restores.length) restores.pop()!();
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

test("bridge routing and deliverAs options are per owner and honor disposer", async () => {
	const prev = SESSION_DRIVERS.pi;
	SESSION_DRIVERS.pi = () => new FakeDriver();
	restores.push(() => { SESSION_DRIVERS.pi = prev; });

	const a = makeBridge();
	const b = makeBridge();
	const disposeA = registerOwnerBridge("owner-A", a.bridge);
	registerOwnerBridge("owner-B", b.bridge);
	const cwd = tempDir("route");

	const t1 = startTask("pi", "one", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "owner-A" });
	const t2 = startTask("pi", "two", cwd, "readonly", "nextTurn", 60_000, undefined, undefined, { ownerId: "owner-A" });
	const t3 = startTask("pi", "three", cwd, "readonly", "followUp", 60_000, undefined, undefined, { ownerId: "owner-B" });
	const t4 = startTask("pi", "four", cwd, "readonly", "off", 60_000, undefined, undefined, { ownerId: "owner-A" });

	for (const [i, t] of [t1, t2, t3, t4].entries()) {
		const d = t.driver as FakeDriver;
		d.finish(`answer ${i + 1}`);
		await t.finalizePromise;
	}

	assert.equal(a.sent.length, 2);
	assert.equal(b.sent.length, 1);
	assert.deepEqual(a.sent[0]!.options, { deliverAs: "steer", triggerTurn: true });
	assert.deepEqual(a.sent[1]!.options, { deliverAs: "nextTurn", triggerTurn: false });
	assert.deepEqual(b.sent[0]!.options, { deliverAs: "followUp", triggerTurn: true });
	assert.equal(a.sent[0]!.message.details?.ownerId, "owner-A");
	assert.equal(b.sent[0]!.message.details?.ownerId, "owner-B");
	assert.equal(t4.notified, true);

	// Stale disposer must not clobber replacement bridge.
	const a2 = makeBridge();
	registerOwnerBridge("owner-A", a2.bridge);
	disposeA();
	const t5 = startTask("pi", "five", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "owner-A" });
	(t5.driver as FakeDriver).finish("after replacement");
	await t5.finalizePromise;
	assert.equal(a2.sent.length, 1);
});

test("missing or throwing bridge queues pending and retryPendingNotifications retries by owner", async () => {
	const prev = SESSION_DRIVERS.pi;
	SESSION_DRIVERS.pi = () => new FakeDriver();
	restores.push(() => { SESSION_DRIVERS.pi = prev; });
	const cwd = tempDir("pending");

	const tA = startTask("pi", "A", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "owner-A" });
	const tB = startTask("pi", "B", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "owner-B" });
	(tA.driver as FakeDriver).finish("answer A");
	(tB.driver as FakeDriver).finish("answer B");
	await tA.finalizePromise;
	await tB.finalizePromise;

	assert.equal(tA.notified, false);
	assert.equal(tB.notified, false);
	assert.ok(taskRegistry.pendingNotificationIds.has(tA.id));
	assert.ok(taskRegistry.pendingNotificationIds.has(tB.id));

	// Only A registers a bridge -> A's notice goes out, B stays queued.
	const a = makeBridge();
	registerOwnerBridge("owner-A", a.bridge);
	assert.equal(a.sent.length, 1);
	assert.equal(tA.notified, true);
	assert.equal(tB.notified, false);
	assert.ok(taskRegistry.pendingNotificationIds.has(tB.id));

	// Throwing bridge for B: retry keeps B queued and unnotified.
	let shouldThrow = true;
	const bSent: Sent[] = [];
	const flaky: HubHostBridge = {
		sendMessage(message, options) {
			if (shouldThrow) throw new Error("owner agent not live");
			bSent.push({ message, options });
		},
	};
	registerOwnerBridge("owner-B", flaky);
	retryPendingNotifications("owner-B");
	assert.equal(tB.notified, false);
	assert.ok(taskRegistry.pendingNotificationIds.has(tB.id));

	// Once bridge stops throwing, retry delivers B without touching A.
	shouldThrow = false;
	retryPendingNotifications("owner-B");
	assert.equal(bSent.length, 1);
	assert.equal(tB.notified, true);
	assert.ok(!taskRegistry.pendingNotificationIds.has(tB.id));

	// Owner filter ignores other owners' pending ids.
	const tC = startTask("pi", "C", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "owner-C" });
	(tC.driver as FakeDriver).finish("answer C");
	await tC.finalizePromise;
	assert.equal(tC.notified, false);
	retryPendingNotifications("owner-A");
	assert.equal(tC.notified, false);
	retryPendingNotifications();
	assert.equal(tC.notified, false); // still no bridge for C
});

test("watchdog uses pi deliverAs rules and leaves unclaimed stalls for retry", () => {
	const prev = SESSION_DRIVERS.pi;
	SESSION_DRIVERS.pi = () => new FakeDriver();
	restores.push(() => { SESSION_DRIVERS.pi = prev; });
	const a = makeBridge();
	registerOwnerBridge("owner-A", a.bridge);
	let now = 1_000_000;
	stallClock.now = () => now;

	const cwd = tempDir("wd");
	const tNext = startTask("pi", "watch me", cwd, "readonly", "nextTurn", 10_000, undefined, undefined, { ownerId: "owner-A" });
	now += 20_000;
	scanWatchdogs();
	assert.equal(a.sent.length, 1);
	assert.deepEqual(a.sent[0]!.options, { deliverAs: "nextTurn", triggerTurn: false });
	assert.equal(a.sent[0]!.message.details?.kind, "external-agent-watchdog");
	assert.equal(tNext.watchdogNotices, 1);

	scanWatchdogs();
	assert.equal(a.sent.length, 1, "no duplicate within spacing");
	now += 10_000;
	scanWatchdogs();
	assert.equal(a.sent.length, 2);

	const tFail = startTask("pi", "needs bridge", cwd, "readonly", "followUp", 10_000, undefined, undefined, { ownerId: "owner-Fail" });
	now += 20_000;
	const failSent: Sent[] = [];
	let shouldThrow = true;
	registerOwnerBridge("owner-Fail", {
		sendMessage(message, options) {
			if (shouldThrow) throw new Error("owner not live");
			failSent.push({ message, options });
		},
	});
	scanWatchdogs();
	assert.equal(tFail.watchdogNotices, 0);
	assert.equal(failSent.length, 0);
	shouldThrow = false;
	scanWatchdogs();
	assert.equal(tFail.watchdogNotices, 1);
	assert.deepEqual(failSent[0]!.options, { deliverAs: "steer", triggerTurn: true });
});

test("in-flight external_agent_wait suppresses push and delivers answer in receipt", async () => {
	const prev = SESSION_DRIVERS.pi;
	let made: FakeDriver | undefined;
	SESSION_DRIVERS.pi = () => {
		const d = new FakeDriver();
		made = d;
		return d;
	};
	restores.push(() => { SESSION_DRIVERS.pi = prev; });
	const a = makeBridge();
	registerOwnerBridge("owner-A", a.bridge);

	const cwd = tempDir("wait-dedup");
	const started = await runHubTool("external_agent_start", { agent: "pi", task: "work", notify: "steer", mode: "readonly" }, {
		ownerId: "owner-A", cwd, sessionDir: path.join(cwd, "sess"),
	});
	const taskId = (started.details.task as { taskId: string }).taskId;
	const task = tasksLookup(taskId);

	const waitPromise = runHubTool("external_agent_wait", { taskIds: [taskId], timeout: 10 }, {
		ownerId: "owner-A", cwd, sessionDir: path.join(cwd, "sess"),
	});
	assert.ok(task.waiters && task.waiters.size === 1, "waiter token registered synchronously");

	setTimeout(() => made!.finish("answer from waited task"), 25);
	const waited = await waitPromise;
	assert.ok(waited.text.includes("answer from waited task"));
	assert.equal(task.notified, true, "wait claims task notification");
	assert.equal(a.sent.length, 0, "no duplicate push for waited task");
	assert.equal(task.waiters!.size, 0);
});

import { tasks as allTasks } from "../src/hub/registry.ts";
function tasksLookup(id: string) { return allTasks.get(id)!; }

test("notifyFleetChanged coalesces microtask notifications to taskRegistry.notifyFleet callback", async () => {
	let calls = 0;
	taskRegistry.notifyFleet = () => { calls += 1; };
	const { notifyFleetChanged } = await import("../src/hub/registry.ts");
	notifyFleetChanged();
	notifyFleetChanged();
	notifyFleetChanged();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(calls, 1);
});
