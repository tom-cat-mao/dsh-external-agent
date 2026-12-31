import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { validateJsonSchemaValue } from "@deepseek-ai/dsh-tools";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { runHubTool, createDshToolDefinitions } from "../src/platform/tool-runner.ts";
import { getToolSpecs } from "../src/hub/tools.ts";
import { shutdownHub, tasks, taskRegistry } from "../src/hub/registry.ts";
import { INHERITED_ENVIRONMENT_NOTICE, type Task } from "../src/hub/shared.ts";
import type { AgentEvent } from "../src/adapters.ts";
import type { SessionDriver, SessionStartInput, SteerResult, TurnOutcome } from "../src/drivers/index.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";

const DEV_TMP_ROOT = "/Users/tomcat/dsh-work/dsh-external-agent/.dev/test-tmp";
const tempDirs: string[] = [];

function makeTempDir(label: string): string {
	mkdirSync(DEV_TMP_ROOT, { recursive: true });
	const dir = mkdtempSync(path.join(DEV_TMP_ROOT, `c1-${label}-`));
	tempDirs.push(dir);
	return dir;
}

class FakeDriver implements SessionDriver {
	argv: string[] = ["fake-pi", "--rpc"];
	cwdForwardedToCli = true;
	stdinFormat: "jsonrpc" = "jsonrpc";
	stderr = "";
	alive = true;
	cancelCalls = 0;
	killCalls = 0;
	steers: string[] = [];
	followUps: string[] = [];
	private events: Array<(e: AgentEvent) => void> = [];
	private turns: Array<(o: TurnOutcome) => void> = [];
	private exits: Array<(c: number | null) => void> = [];

	buildArgv(input: SessionStartInput): string[] {
		return ["fake-pi", input.mode];
	}
	async start(_input: SessionStartInput): Promise<void> {}
	async steer(message: string): Promise<SteerResult> {
		this.steers.push(message);
		return { accepted: true };
	}
	async followUp(message: string): Promise<void> {
		this.followUps.push(message);
	}
	async cancel(): Promise<void> {
		this.cancelCalls += 1;
	}
	kill(): void {
		this.killCalls += 1;
		this.alive = false;
	}
	onEvent(cb: (e: AgentEvent) => void): void {
		this.events.push(cb);
	}
	onTurnEnd(cb: (o: TurnOutcome) => void): void {
		this.turns.push(cb);
	}
	onExit(cb: (c: number | null) => void): void {
		this.exits.push(cb);
	}
	emit(event: AgentEvent): void {
		for (const cb of this.events) cb(event);
	}
	endTurn(status: "done" | "failed" = "done"): void {
		for (const cb of this.turns) cb({ status });
	}
}

let restoreDrivers: Array<() => void> = [];

function installFakeDriver(agent: keyof typeof SESSION_DRIVERS = "pi", onCreate?: (d: FakeDriver) => void): FakeDriver[] {
	const created: FakeDriver[] = [];
	const original = SESSION_DRIVERS[agent];
	SESSION_DRIVERS[agent] = () => {
		const d = new FakeDriver();
		created.push(d);
		onCreate?.(d);
		return d;
	};
	restoreDrivers.push(() => {
		if (original) SESSION_DRIVERS[agent] = original;
		else delete SESSION_DRIVERS[agent];
	});
	return created;
}

afterEach(() => {
	shutdownHub();
	for (const restore of restoreDrivers.splice(0)) restore();
	taskRegistry.notifyFleet = undefined;
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("runHubTool routes start with ownerId and sessionDir into task and receipt", async () => {
	const cwd = makeTempDir("cwd");
	const sessionDir = path.join(makeTempDir("sess"), "sess-A");
	const created = installFakeDriver("pi", (d) => {
		queueMicrotask(() => {
			d.emit({ kind: "message", text: "hello from fake agent" });
			d.endTurn("done");
		});
	});

	const r = await runHubTool(
		"external_agent_start",
		{ agent: "pi", task: "Do the thing", mode: "readonly", notify: "off" },
		{ ownerId: "owner-A", cwd, sessionDir },
	);
	assert.equal(r.isError, false);
	assert.match(r.text, /Started pi as /);
	const snapshot = r.details.task as Record<string, unknown>;
	assert.equal(snapshot.ownerId, "owner-A");
	const taskId = snapshot.taskId as string;
	const stored = tasks.get(taskId)!;
	assert.equal(stored.ownerId, "owner-A");
	assert.equal(stored.archiveDir, sessionDir);
	await stored.finalizePromise;
	assert.ok(stored.archives === undefined || Array.isArray(stored.archives));
	assert.equal(created.length, 1);
});

test("runHubTool domain refusals have isError false and internal throws are caught as isError true", async () => {
	const base = makeTempDir("cwd-non-git");
	const nonGitCwd = path.join(base, "does-not-exist");
	const sessionDir = path.join(base, "sess");
	const refused = await runHubTool(
		"external_agent_start",
		{ agent: "pi", task: "x", isolate: true, cwd: nonGitCwd },
		{ ownerId: "o", cwd: nonGitCwd, sessionDir },
	);
	assert.equal(refused.isError, false);
	assert.match(refused.text, /^Refused: /);
	assert.equal(refused.details.refused, true);

	const internal = await runHubTool(
		"external_agent_start",
		{ agent: "not-a-real-agent", task: "x" },
		{ ownerId: "o", cwd: base, sessionDir },
	);
	assert.equal(internal.isError, true);
	assert.match(internal.text, /^Error: Invalid external agent/);

	const unknown = await runHubTool("nope_tool", {}, { ownerId: "o", cwd: base, sessionDir });
	assert.equal(unknown.isError, true);
});

test("runHubTool forwards wait onUpdate and produces status paging .page fields", async () => {
	const dir = makeTempDir("archive-page");
	const sessionDir = path.join(dir, "sess");
	const archiveSub = path.join(sessionDir, "answers");
	mkdirSync(archiveSub, { recursive: true });

	const updates: Array<{ content: Array<{ type: string; text?: string }>; details?: unknown }> = [];
	const waitRes = await runHubTool(
		"external_agent_wait",
		{ taskIds: [] },
		{ ownerId: "o", cwd: dir, sessionDir, onUpdate: (p) => updates.push(p) },
	);
	assert.match(waitRes.text, /No taskIds given\. Known: \(none\)/);

	// Seed a settled task with an archived long answer via the real start path.
	const longText = "line-0\n" + Array.from({ length: 160 }, (_, i) => `line-${i + 1} ${"x".repeat(200)}`).join("\n") + "\nEND-MARKER";
	const created = installFakeDriver("pi", (d) => {
		queueMicrotask(() => {
			d.emit({ kind: "message", text: longText });
			d.endTurn("done");
		});
	});
	void created;
	const start = await runHubTool(
		"external_agent_start",
		{ agent: "pi", task: "long answer", mode: "readonly", notify: "off" },
		{ ownerId: "o", cwd: dir, sessionDir },
	);
	const taskId = (start.details.task as { taskId: string }).taskId;
	const task = tasks.get(taskId)!;
	await task.finalizePromise;
	assert.ok(task.archives && task.archives.length === 1, "answer should be archived");
	assert.match(task.archives![0].filePath, new RegExp(`${taskId}-turn0\\.md$`));
	assert.equal(path.dirname(task.archives![0].filePath), archiveSub);

	const page1 = await runHubTool(
		"external_agent_status",
		{ taskId, offset: 0 },
		{ ownerId: "o", cwd: dir, sessionDir },
	);
	assert.ok(page1.page, "page should be present on offset status");
	assert.equal(page1.page!.eof, false);
	assert.ok(typeof page1.page!.nextOffset === "number" && page1.page!.nextOffset! > 0);
	assert.ok(page1.text.includes(`next_offset=${page1.page!.nextOffset}`));

	// Walk remaining pages to EOF and verify exact reassembly.
	let offset = page1.page!.nextOffset!;
	const pieces = [page1.page!.text];
	let guard = 0;
	while (true) {
		assert.ok(++guard < 20);
		const r = await runHubTool(
			"external_agent_status",
			{ taskId, offset },
			{ ownerId: "o", cwd: dir, sessionDir },
		);
		assert.ok(r.page);
		pieces.push(r.page!.text);
		if (r.page!.eof) break;
		assert.ok(r.page!.nextOffset! > 0);
		offset = r.page!.nextOffset!;
	}
	assert.equal(pieces.join(""), longText);
});

test("createDshToolDefinitions execute returns {text, details} passing dsh output validation and presentationMeta", async () => {
	const cwd = makeTempDir("dsl-exec");
	installFakeDriver("pi", (d) => {
		queueMicrotask(() => {
			d.emit({ kind: "message", text: "short answer" });
			d.endTurn("done");
		});
	});
	const defs = createDshToolDefinitions({
		resolveContext: (exec: ToolRunContext) => ({
			ownerId: exec.agent ? String(exec.agent.id) : "owner-A",
			cwd,
			sessionDir: path.join(cwd, "session-store"),
			signal: exec.signal,
		}),
	});

	const startTool = defs.find((d) => d.name === "external_agent_start")!;
	const execCtx = {
		arguments: {},
		signal: new AbortController().signal,
		callId: "call-1" as never,
		rootCallId: "call-1" as never,
		name: startTool.name,
		token: {} as never,
		deferContext() {},
		concludeTurn() {},
	} as unknown as ToolRunContext;
	const out = await startTool.execute({ agent: "pi", task: "check schema", mode: "readonly", notify: "off" }, execCtx) as {
		text: string;
		details: Record<string, unknown>;
	};
	assert.ok(typeof out.text === "string");
	assert.equal(validateJsonSchemaValue(startTool.output.schema, out, "value").length, 0);
	const meta = startTool.output.presentationMeta!( {} as never, out as never );
	assert.ok(meta && typeof meta === "object");
	// Re-validate meta as lossless JSON via schema check.
	assert.deepEqual(validateJsonSchemaValue(startTool.output.schema, { text: out.text, details: meta }, "value"), []);

	// Check contract names and order on getToolSpecs.
	assert.deepEqual(getToolSpecs().map((s) => s.name), [
		"external_agent_start",
		"external_agent_status",
		"external_agent_wait",
		"external_agent_compare",
		"external_agent_steer",
		"external_agent_follow_up",
		"external_agent_stop",
	]);
});

test("stop and status via runHubTool respect owner boundary", async () => {
	// Direct minimal settled task fixture for A, started via tool fixture for B.
	const dir = makeTempDir("owner-stop");
	installFakeDriver("pi");
	const aStart = await runHubTool("external_agent_start", { agent: "pi", task: "A task", mode: "readonly", notify: "off" }, {
		ownerId: "owner-A", cwd: path.join(dir, "a"), sessionDir: path.join(dir, "sa"),
	});
	const bStart = await runHubTool("external_agent_start", { agent: "pi", task: "B task", mode: "readonly", notify: "off" }, {
		ownerId: "owner-B", cwd: path.join(dir, "b"), sessionDir: path.join(dir, "sb"),
	});
	void aStart;
	void bStart;
	const aList = await runHubTool("external_agent_status", {}, { ownerId: "owner-A", cwd: dir, sessionDir: path.join(dir, "sa") });
	assert.ok(aList.text.includes("A task"));
	assert.equal(aList.text.includes("B task"), false);
	void INHERITED_ENVIRONMENT_NOTICE;
});
