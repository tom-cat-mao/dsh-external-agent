import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { AgentEvent } from "../src/adapters.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import type { SessionDriver, SessionStartInput, SteerResult, TurnOutcome } from "../src/drivers/index.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import { closeIdleSession, getOwnedTask, meter, pushEvent, shutdownHub, startTask, tasks } from "../src/hub/registry.ts";

const TMP_BASE = "/Users/tomcat/dsh-work/dsh-external-agent/.dev/test-tmp";
const tempDirs: string[] = [];
const drivers: FakeDriver[] = [];
const restores: Array<() => void> = [];

function tempDir(label: string): string {
	mkdirSync(TMP_BASE, { recursive: true });
	const d = mkdtempSync(path.join(TMP_BASE, `c1-${label}-`));
	tempDirs.push(d);
	return d;
}

class FakeDriver implements SessionDriver {
	argv: string[] = ["fake"];
	cwdForwardedToCli = true;
	stderr = "";
	alive = true;
	readonly stdinFormat = "jsonrpc" as const;
	steers: string[] = [];
	followUps: string[] = [];
	steerResult: SteerResult = { accepted: true };
	private ev: Array<(e: AgentEvent) => void> = [];
	private end: Array<(o: TurnOutcome) => void> = [];

	buildArgv(input: SessionStartInput): string[] { return ["fake", input.mode]; }
	async start(_input: SessionStartInput): Promise<void> {}
	async steer(m: string): Promise<SteerResult> { this.steers.push(m); return this.steerResult; }
	async followUp(m: string): Promise<void> { this.followUps.push(m); }
	async cancel(): Promise<void> {}
	kill(): void { this.alive = false; }
	onEvent(cb: (e: AgentEvent) => void): void { this.ev.push(cb); }
	onTurnEnd(cb: (o: TurnOutcome) => void): void { this.end.push(cb); }
	onExit(_cb: (c: number | null) => void): void {}
	finish(text: string, status: "done" | "failed" = "done"): void {
		for (const cb of this.ev) cb({ kind: "message", text });
		for (const cb of this.end) cb({ status });
	}
}

function install(...agents: Array<keyof typeof SESSION_DRIVERS>): void {
	for (const agent of agents) {
		const prev = SESSION_DRIVERS[agent];
		SESSION_DRIVERS[agent] = () => {
			const d = new FakeDriver();
			drivers.push(d);
			return d;
		};
		restores.push(() => {
			if (prev) SESSION_DRIVERS[agent] = prev;
			else delete SESSION_DRIVERS[agent];
		});
	}
}

async function start(ownerId: string, base: string, extra: Record<string, unknown> = {}): Promise<string> {
	const cwd = path.join(base, `${ownerId}-${drivers.length}`);
	mkdirSync(cwd, { recursive: true });
	const r = await runHubTool("external_agent_start", { agent: "pi", mode: "readonly", notify: "off", ...extra }, {
		ownerId, cwd, sessionDir: path.join(cwd, "sess"),
	});
	return (r.details.task as { taskId: string }).taskId;
}

afterEach(() => {
	shutdownHub();
	while (restores.length) restores.pop()!();
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
	drivers.length = 0;
});

test("status list, detail and stop filter strictly by owner", async () => {
	install("pi");
	const base = tempDir("iso1");
	const a1 = await start("owner-A", base, { task: "A alpha brief" });
	const a2 = await start("owner-A", base, { task: "A second brief" });
	const b1 = await start("owner-B", base, { task: "B secret beta brief" });

	assert.ok(getOwnedTask("owner-A", a1));
	assert.equal(getOwnedTask("owner-A", b1), undefined);
	assert.ok(getOwnedTask("owner-B", b1));

	const listA = await runHubTool("external_agent_status", {}, { ownerId: "owner-A", cwd: base, sessionDir: path.join(base, "sa") });
	const listed = (listA.details as { tasks: Array<{ taskId: string }> }).tasks.map((t) => t.taskId).sort();
	assert.deepEqual(listed, [a1, a2].sort());
	assert.ok(listA.text.includes("A alpha brief"));
	assert.equal(listA.text.includes("B secret beta"), false);

	const foreign = await runHubTool("external_agent_status", { taskId: b1 }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	const knownIds = foreign.text.split("Known: ")[1]!.split(", ").sort();
	assert.deepEqual(knownIds, [a1, a2].sort());
	assert.equal(foreign.text.includes("B secret beta"), false);

	const listC = await runHubTool("external_agent_status", {}, { ownerId: "owner-C", cwd: base, sessionDir: base });
	assert.equal(listC.text, "No external agent tasks in this session.");

	// stop(all) from A stops only A's running tasks.
	const stopAll = await runHubTool("external_agent_stop", { all: true }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal(stopAll.text, `Stopped: ${a1}, ${a2}`);
	assert.equal(tasks.get(a1)!.state, "stopped");
	assert.equal(tasks.get(a2)!.state, "stopped");
	assert.equal(tasks.get(b1)!.state, "running");

	// stop foreign from A is unknown with A's known list only.
	const stopForeign = await runHubTool("external_agent_stop", { taskId: b1 }, { ownerId: "owner-C", cwd: base, sessionDir: base });
	assert.equal(stopForeign.text, "Unknown or missing taskId. Known: ");
});

test("wait treats foreign taskIds as unknown and ignores them in partial lists", async () => {
	install("pi");
	const base = tempDir("iso-wait");
	const a1 = await start("owner-A", base, { task: "A to wait on" });
	const b1 = await start("owner-B", base, { task: "B running task" });

	const allForeign = await runHubTool("external_agent_wait", { taskIds: [b1, "ghost-id"] }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.ok(allForeign.text.startsWith(`Unknown taskIds: ${b1}, ghost-id. Known: ${a1}`));
	assert.deepEqual(allForeign.details, {});

	const ac = new AbortController();
	const waitP = runHubTool("external_agent_wait", { taskIds: [a1, b1], timeout: 5 }, { ownerId: "owner-A", cwd: base, sessionDir: base, signal: ac.signal });
	setTimeout(() => ac.abort(), 30);
	const res = await waitP;
	assert.ok(res.text.includes(`Unknown taskIds (ignored): ${b1}`));
	assert.equal(res.text.includes(`Known: ${b1}`), false);
	// Wait never operated on b1 (still running on B).
	assert.equal(tasks.get(b1)!.state, "running");
});

test("steer, follow_up and relay refuse foreign taskIds", async () => {
	install("pi");
	const base = tempDir("iso-steer");
	const a1 = await start("owner-A", base, { task: "A source" });
	const a2 = await start("owner-A", base, { task: "A target" });
	const b1 = await start("owner-B", base, { task: "B target" });

	// Settle a1 with a message.
	drivers[0]!.finish("A settled answer");
	await tasks.get(a1)!.finalizePromise;

	// steer foreign refused
	const st = await runHubTool("external_agent_steer", { taskId: b1, message: "go" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal((st.details as { steered: boolean }).steered, false);
	assert.ok(st.text.startsWith(`Unknown taskId "${b1}". Known: `));
	assert.equal(drivers[1]!.steers.length, 0);

	// follow_up foreign refused
	const fu = await runHubTool("external_agent_follow_up", { taskId: b1, message: "hi" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal((fu.details as { continued: boolean }).continued, false);

	// relay with foreign target refused
	const relT = await runHubTool("external_agent_follow_up", { taskId: b1, fromTaskId: a1, message: "ignored" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.ok(relT.text.startsWith(`Relay refused: unknown taskId "${b1}".`));
	assert.equal(tasks.get(b1)!.state, "running");
	assert.equal(drivers[2]!.steers.length, 0);
	assert.equal(drivers[2]!.followUps.length, 0);

	// relay with foreign source refused (B tries to read A's settled answer into B's own target)
	const relS = await runHubTool("external_agent_follow_up", { taskId: b1, fromTaskId: a1, message: "ignored" }, { ownerId: "owner-B", cwd: base, sessionDir: base });
	assert.ok(relS.text.startsWith(`Relay refused: unknown fromTaskId "${a1}".`));
	assert.equal(drivers[2]!.steers.length, 0);
	assert.equal(drivers[2]!.followUps.length, 0);

	// Same-owner follow-up works on A's own settled task
	const ownFu = await runHubTool("external_agent_follow_up", { taskId: a1, message: "second turn" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal((ownFu.details as { continued: boolean }).continued, true);
	assert.deepEqual(drivers[0]!.followUps, ["second turn"]);
	void a2;
});

test("steer guards and follow-up guards on own tasks", async () => {
	install("pi");
	const base = tempDir("guards");
	const id = await start("owner-A", base, { task: "running task" });

	// Blank message
	const blank = await runHubTool("external_agent_steer", { taskId: id, message: "  " }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal(blank.text, "A non-empty message is required.");

	// Follow-up while running suggests steer for pi (steer-capable)
	const runningFu = await runHubTool("external_agent_follow_up", { taskId: id, message: "go" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.match(runningFu.text, /is still running\. Use external_agent_steer/);

	// Rejected steer with 'turn' reason suggests follow_up
	drivers[0]!.steerResult = { accepted: false, reason: "active turn ended" };
	const rej = await runHubTool("external_agent_steer", { taskId: id, message: "late" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal((rej.details as { steered: boolean }).steered, false);
	assert.match(rej.text, /turn already ended|external_agent_follow_up/);
	drivers[0]!.steerResult = { accepted: true };

	// Settle then steer -> not running message points to follow_up
	drivers[0]!.finish("done answer");
	await tasks.get(id)!.finalizePromise;
	const stSettled = await runHubTool("external_agent_steer", { taskId: id, message: "hi" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal(stSettled.text, `${id} is not running (done). Use external_agent_follow_up taskId="${id}" to continue its session.`);

	// Close idle session -> follow_up refused because session reclaimed
	assert.equal(closeIdleSession(tasks.get(id)!), true);
	assert.equal(closeIdleSession(tasks.get(id)!), false);
	const fu = await runHubTool("external_agent_follow_up", { taskId: id, message: "after close" }, { ownerId: "owner-A", cwd: base, sessionDir: base });
	assert.equal(fu.text.includes("reclaimed"), true);
	assert.equal((fu.details as { sessionAlive?: boolean }).sessionAlive, false);
});

test("getOwnedTask treats undefined ownerId as UNOWNED_OWNER", async () => {
	const base = tempDir("unowned");
	install("pi");
	const task = startTask("pi", "legacy task", base, "readonly", "off", 60_000, undefined, undefined, {});
	assert.equal(task.ownerId, "unowned");
	assert.equal(UNOWNED_OWNER_VALUE(), "unowned");
	void UNOWNED_OWNER;
	assert.ok(getOwnedTask("unowned", task.id));
	assert.equal(getOwnedTask("someone", task.id), undefined);
});

import { UNOWNED_OWNER } from "../src/hub/registry.ts";
function UNOWNED_OWNER_VALUE(): string { return UNOWNED_OWNER; }

test("meter records CLI usage and dispatch/refusal counters without inflating on refusals", async () => {
	install("pi");
	const base = tempDir("meter");
	const before = meter.snapshot().dispatchTotal;
	const id = await start("owner-A", base, { task: "metered" });
	const task = tasks.get(id)!;
	pushEvent(task, { kind: "usage", text: "tokens", usage: { in: 12, out: 7, cached: 3 }, costUsd: 0.02 });
	pushEvent(task, { kind: "usage", text: "tokens", usage: { in: 10, out: 5 } });
	const totals = meter.totalsFor(id)!;
	assert.equal(totals.in, 22);
	assert.equal(totals.out, 12);
	assert.equal(totals.cached, 3);
	assert.equal(totals.costUsd, 0.02);
	assert.equal(meter.snapshot().dispatchTotal, before + 1);

	// Non-pi extensions refusal: refused recorded, dispatch not counted, no task row.
	const refused = await runHubTool("external_agent_start", { agent: "codex", task: "x", extensions: ["a.ts"] }, { ownerId: "owner-A", cwd: base, sessionDir: path.join(base, "s") });
	assert.equal(refused.isError, false);
	assert.ok(refused.text.includes("Refused: extensions and noExtensions are pi-only options"));
	assert.equal(refused.details.refused, true);
	const after = meter.snapshot();
	assert.equal(after.dispatchTotal, before + 1, "refusal did not increment dispatchTotal");
	assert.ok(Object.values(after.refusedTotal).some((n) => n >= 1), "refusal counted");

	// Write/yolo directory conflict on running task refuses
	const writeBase = tempDir("conflict");
	const w1 = await start("owner-A", writeBase, { mode: "write", task: "first writer", cwd: writeBase });
	const w2 = await runHubTool("external_agent_start", { agent: "pi", task: "second writer", mode: "write", cwd: writeBase }, { ownerId: "owner-B", cwd: writeBase, sessionDir: path.join(writeBase, "sess") });
	assert.equal(w2.details.refused, true);
	assert.match(w2.text, new RegExp(`${w1} is already running a write task`));
});
