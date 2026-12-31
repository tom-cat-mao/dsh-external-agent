import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { createDshToolDefinitions, runHubTool } from "../src/platform/tool-runner.ts";
import { createLazyToolController } from "../src/platform/lazy-tools.ts";
import { verifyExec, killActiveVerifyProcesses } from "../src/platform/verify-exec.ts";
import { sessionDirForOwner } from "../src/platform/host-bridge.ts";
import {
	beginFollowUpTurn,
	setOwnerLazyParking,
	shutdownHub,
	stopTask,
	tasks,
} from "../src/hub/registry.ts";
import type { Task } from "../src/hub/shared.ts";
import { ALWAYS_ON_TOOL_NAMES, EXTERNAL_AGENT_TOOL_NAMES, LAZY_TOOL_NAMES } from "../src/ui-types.ts";

const TMP_ROOT = join(process.cwd(), ".dev", "test-tmp");
mkdirSync(TMP_ROOT, { recursive: true });

function mkTmp(): string {
	return mkdtempSync(join(TMP_ROOT, "hardening-"));
}

function sleep(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}

function fakeTask(overrides: Record<string, unknown>): Task {
	return {
		id: "fake-1",
		agent: "pi",
		ownerId: "owner-a",
		state: "running",
		mode: "readonly",
		task: "fake task",
		cwd: TMP_ROOT,
		startedAt: Date.now(),
		endedAt: undefined,
		events: [],
		answerStartIndex: 0,
		exitCode: null,
		dispatch: { argv: [], model: {}, effort: {} },
		notify: "followUp",
		notified: false,
		waiters: new Set<string>(),
		transport: "oneshot",
		sessionAlive: false,
		...overrides,
	} as unknown as Task;
}

test("all seven dsh tool definitions omit isConcurrencySafe so they run as exclusive barriers", () => {
	const defs = createDshToolDefinitions({
		resolveContext: () => ({ ownerId: "o", cwd: TMP_ROOT, sessionDir: TMP_ROOT }),
	});
	assert.deepEqual(defs.map((d) => d.name), [...EXTERNAL_AGENT_TOOL_NAMES]);
	for (const def of defs) {
		assert.equal("isConcurrencySafe" in def, false, `${def.name} must be exclusive`);
		assert.equal(def.timeoutMs, undefined);
		assert.equal(def.host, "independent");
	}
});

test("verifyExec resolves 124 within fallback window when a detached grandchild holds stdout", async () => {
	const dir = mkTmp();
	let grandchildPid: number | undefined;
	const scriptPath = join(dir, "grandchild.mjs");
	writeFileSync(scriptPath, [
		'import { spawn } from "node:child_process";',
		'const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { detached: true, stdio: ["ignore", 1, 2] });',
		'c.unref();',
		'process.stdout.write("GRANDCHILD_PID=" + c.pid + "\\n");',
		'setTimeout(() => {}, 20000);',
		"",
	].join("\n"));
	try {
		const started = Date.now();
		const result = await verifyExec("node", [scriptPath], { cwd: dir, timeout: 500 });
		const elapsed = Date.now() - started;
		assert.equal(result.code, 124, `expected 124, got ${result.code}: ${result.stderr}`);
		assert.ok(elapsed >= 1100 && elapsed < 6000, `expected ~1.5s fallback resolution, got ${elapsed}ms`);
		const match = /GRANDCHILD_PID=(\d+)/.exec(result.stdout);
		grandchildPid = match ? Number(match[1]) : undefined;
		assert.ok(grandchildPid && grandchildPid > 0, `grandchild pid not captured in: ${result.stdout}`);
	} finally {
		if (grandchildPid && Number.isFinite(grandchildPid)) {
			try { process.kill(-grandchildPid, "SIGKILL"); } catch { /* group gone */ }
			try { process.kill(Number(grandchildPid), "SIGKILL"); } catch { /* already exited */ }
		}
		killActiveVerifyProcesses();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("killActiveVerifyProcesses settles in-flight verify runs promptly with code 137", async () => {
	const dir = mkTmp();
	try {
		const pending = verifyExec("bash", ["-c", "sleep 30"], { cwd: dir, timeout: 25_000 });
		await sleep(120);
		const started = Date.now();
		killActiveVerifyProcesses();
		const result = await pending;
		assert.equal(result.code, 137);
		assert.ok(Date.now() - started < 2_000);
		killActiveVerifyProcesses();
	} finally {
		killActiveVerifyProcesses();
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeDefs(): ToolDefinition[] {
	return EXTERNAL_AGENT_TOOL_NAMES.map((name) =>
		defineTool({
			name,
			description: `Fake ${name}`,
			parameters: {},
			output: {
				schema: { type: "object", additionalProperties: false, properties: {} },
				render: () => [],
			},
			execute: async () => ({}),
		}),
	);
}

test("header-restored lazy tools survive reconcile() and owner parking updates", () => {
	const ownerId = "owner-lazy-resume";
	const listeners = new Map<string, Array<(payload?: unknown) => unknown>>();
	const agent = {
		id: ownerId,
		session: { requestHeader: () => ({ tools: EXTERNAL_AGENT_TOOL_NAMES.map((name) => ({ name })) }) },
	};
	const ctx = {
		tools: {
			include: () => () => {},
			register: () => {},
		},
		agents: {
			list: () => [agent],
			get: (id: string) => (id === ownerId ? agent : undefined),
		},
		on: (name: string, fn: (payload?: unknown) => unknown) => {
			const arr = listeners.get(name) ?? [];
			arr.push(fn);
			listeners.set(name, arr);
			return () => {};
		},
	} as unknown as Context;

	const controller = createLazyToolController({
		ctx,
		definitions: makeDefs(),
		isLazyEnabled: () => true,
		setOwnerLazyParking,
	});

	try {
		controller.seedAgent(agent);
		const namesBefore = controller.getActiveToolNames(ownerId);
		for (const lazyName of LAZY_TOOL_NAMES) {
			assert.ok(namesBefore.includes(lazyName), `seedAgent must keep ${lazyName} active`);
		}
		for (const fn of listeners.get("loader/volatile-update") ?? []) fn();
		controller.reconcile();
		setOwnerLazyParking(ownerId, true);
		const namesAfter = controller.getActiveToolNames(ownerId);
		for (const lazyName of LAZY_TOOL_NAMES) {
			assert.ok(namesAfter.includes(lazyName), `${lazyName} stripped after reconcile`);
		}
		assert.ok(ALWAYS_ON_TOOL_NAMES.every((n) => namesAfter.includes(n)));
	} finally {
		controller.dispose();
		shutdownHub();
	}
});

test("pre-aborted signal returns immediately from wait and compare without spawning tasks", async () => {
	const dir = mkTmp();
	const fake = fakeTask({ id: "hardening-running-1" });
	tasks.set(fake.id, fake);
	try {
		const signal = AbortSignal.abort(new Error("turn cancelled"));
		const ctx = { ownerId: "owner-a", cwd: dir, sessionDir: dir, signal };

		const w = await runHubTool("external_agent_wait", { taskIds: [fake.id], timeout: 30 }, ctx);
		assert.equal(w.isError, false);
		assert.equal(w.details.aborted, true);
		assert.equal(fake.waiters?.size ?? 0, 0, "aborted wait must release waiter token");

		const beforeTasks = tasks.size;
		const c = await runHubTool(
			"external_agent_compare",
			{ agents: [{ agent: "pi", task: "a" }, { agent: "pi", task: "b" }], timeout: 10 },
			ctx,
		);
		assert.equal(c.isError, false);
		assert.equal(c.details.aborted, true);
		assert.deepEqual(c.details.results, []);
		assert.equal(tasks.size, beforeTasks, "pre-aborted compare must not spawn tasks");
	} finally {
		tasks.delete(fake.id);
		shutdownHub();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("cross-owner write conflict refuses with isolate advice while same-owner keeps stop advice", async () => {
	const dir = mkTmp();
	const other = fakeTask({ id: "hardening-other-writer", ownerId: "owner-other", state: "running", mode: "write", cwd: dir });
	tasks.set(other.id, other);
	try {
		const cross = await runHubTool(
			"external_agent_start",
			{ agent: "pi", mode: "write", cwd: dir, task: "edit something" },
			{ ownerId: "owner-caller", cwd: dir, sessionDir: dir },
		);
		assert.equal(cross.isError, false);
		assert.equal(cross.details.refused, true);
		assert.match(cross.text, /\(another session\)/);
		assert.match(cross.text, /isolate: true/);
		assert.ok(!cross.text.includes("Stop it first"));

		const same = await runHubTool(
			"external_agent_start",
			{ agent: "pi", mode: "write", cwd: dir, task: "edit something" },
			{ ownerId: "owner-other", cwd: dir, sessionDir: dir },
		);
		assert.equal(same.details.refused, true);
		assert.match(same.text, /Stop it first \(external_agent_stop\)/);
	} finally {
		tasks.delete(other.id);
		shutdownHub();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("stopTask followed immediately by beginFollowUpTurn cancels the 2s reclaim timer", async () => {
	let killCount = 0;
	const fake = fakeTask({
		id: "hardening-stop-followup",
		transport: "persistent",
		state: "running",
		sessionAlive: true,
	});
	const driver = {
		alive: true,
		cancel: async () => ({}),
		kill: () => {
			killCount += 1;
		},
	};
	(fake as unknown as { driver: unknown }).driver = driver;
	tasks.set(fake.id, fake);
	try {
		assert.equal(stopTask(fake), true);
		assert.equal(fake.state, "stopped");
		beginFollowUpTurn(fake);
		await sleep(2_250);
		assert.equal(fake.state, "running");
		assert.equal(fake.sessionAlive, true, "session must not be reclaimed after follow-up started");
		assert.equal(killCount, 0, "driver.kill must not be called after follow-up cancelled reclaim");
	} finally {
		fake.state = "done";
		fake.sessionAlive = false;
		tasks.delete(fake.id);
		shutdownHub();
	}
});

test("sessionDirForOwner never emits '.' or '..' path segments", () => {
	const prev = process.env.DSH_HOME;
	const dir = mkTmp();
	process.env.DSH_HOME = dir;
	try {
		for (const bad of [".", ".."]) {
			const p = sessionDirForOwner(bad);
			const leaf = basename(p);
			assert.notEqual(leaf, ".");
			assert.notEqual(leaf, "..");
			assert.ok(p.startsWith(dir));
		}
		assert.notEqual(sessionDirForOwner("."), sessionDirForOwner(".."));
	} finally {
		if (prev === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = prev;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("createTaskWorktree cleans new branch on failure and excludes via --git-common-dir", async () => {
	const { createTaskWorktree } = await import("../src/hub/registry.ts");
	const repo = mkTmp();
	const git = (args: string[], cwd = repo): string =>
		execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], {
			cwd,
			encoding: "utf8",
		});
	let linked = "";
	let innerPath = "";
	try {
		git(["init", "-q", "-b", "main"]);
		git(["commit", "--allow-empty", "-q", "-m", "init"]);
		const occupied = join(repo, "occupied");
		mkdirSync(occupied);
		writeFileSync(join(occupied, "file.txt"), "occupied");
		const failRes = await createTaskWorktree({
			base: repo,
			path: occupied,
			branch: "ea-branch-cleanup-check",
		});
		assert.equal(failRes.ok, false);
		const branches = git(["branch", "--list", "ea-branch-cleanup-check"]);
		assert.equal(branches.trim(), "", `leaked branch: ${branches}`);

		const parentForLinked = mkTmp();
		linked = join(parentForLinked, "linked");
		git(["worktree", "add", "-q", linked, "-b", "linked-branch"]);
		innerPath = join(linked, ".external-agent", "worktrees", "inner-task");
		const okRes = await createTaskWorktree({ base: linked, path: innerPath, branch: "ea-inner-task" });
		assert.equal(okRes.ok, true);
		const status = git(["status", "--porcelain"], linked).trim();
		assert.equal(status, "", `linked worktree dirty after exclude: ${status}`);
	} finally {
		if (innerPath) {
			try { git(["worktree", "remove", "--force", innerPath]); } catch { /* best effort */ }
		}
		try { git(["branch", "-D", "ea-inner-task"]); } catch { /* best effort */ }
		if (linked) {
			try { git(["worktree", "remove", "--force", linked]); } catch { /* best effort */ }
		}
		rmSync(repo, { recursive: true, force: true });
	}
});
