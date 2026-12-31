import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentEvent } from "../src/adapters.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import type { SessionDriver, SessionStartInput, SteerResult, TurnOutcome } from "../src/drivers/index.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import {
	WORKTREE_DIR,
	closeIdleSession,
	createTaskWorktree,
	findGitTopLevel,
	retainedWorktreesLine,
	shutdownHub,
	tasks,
} from "../src/hub/registry.ts";
import { boardDigest, boardFileFrom, compareReport, compareResults, rearmCompareNotifications } from "../src/hub/reporting.ts";
import type { Task } from "../src/hub/shared.ts";

const TMP_ROOT = path.join("/Users/tomcat/dsh-work", "dsh-external-agent", ".dev", "test-tmp");
const tempDirs: string[] = [];
const restores: Array<() => void> = [];
const madeWorktreePaths: string[] = [];

function tempDir(label: string): string {
	mkdirSync(TMP_ROOT, { recursive: true });
	const d = mkdtempSync(path.join(TMP_ROOT, `c1-${label}-`));
	tempDirs.push(d);
	return d;
}

function makeGitRepo(): string {
	const dir = tempDir("repo");
	execFileSync("git", ["-C", dir, "-c", "init.defaultBranch=main", "init"], { stdio: "pipe" });
	execFileSync("git", ["-C", dir, "config", "user.email", "ea-test@example.invalid"]);
	execFileSync("git", ["-C", dir, "config", "user.name", "EA Test"]);
	writeFileSync(path.join(dir, "README.md"), "initial\n");
	execFileSync("git", ["-C", dir, "add", "README.md"]);
	execFileSync("git", ["-C", dir, "commit", "-m", "initial"]);
	return dir;
}

class FakeDriver implements SessionDriver {
	argv: string[] = ["fake"];
	cwdForwardedToCli = true;
	stderr = "";
	alive = true;
	autoAnswer?: string;
	constructor(autoAnswer?: string) {
		this.autoAnswer = autoAnswer;
	}
	private ev: Array<(e: AgentEvent) => void> = [];
	private end: Array<(o: TurnOutcome) => void> = [];
	buildArgv(_i: SessionStartInput): string[] { return ["fake"]; }
	async start(_i: SessionStartInput): Promise<void> {
		if (this.autoAnswer !== undefined) {
			const text = this.startText();
			setTimeout(() => {
				for (const cb of this.ev) cb({ kind: "message", text });
				for (const cb of this.end) cb({ status: "done" });
			}, 20);
		}
	}
	private startText(): string {
		return this.autoAnswer!;
	}
	async steer(_m: string): Promise<SteerResult> { return { accepted: true }; }
	async followUp(_m: string): Promise<void> {}
	async cancel(): Promise<void> {}
	kill(): void { this.alive = false; }
	onEvent(cb: (e: AgentEvent) => void): void { this.ev.push(cb); }
	onTurnEnd(cb: (o: TurnOutcome) => void): void { this.end.push(cb); }
	onExit(_cb: (code: number | null) => void): void {}
}

afterEach(() => {
	shutdownHub();
	while (restores.length) restores.pop()!();
	for (const wt of madeWorktreePaths.splice(0)) {
		try {
			execFileSync("git", ["worktree", "remove", "--force", wt], { stdio: "pipe" });
		} catch {
			/* already removed */
		}
	}
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

test("git worktree helpers create worktrees, exclude root in .git/info and refuse bad refs cleanly", async () => {
	const repo = makeGitRepo();
	const top = await findGitTopLevel(repo);
	assert.equal(top.ok, true);
	if (top.ok) assert.equal(path.resolve(top.toplevel), path.resolve(repo));

	// Nonexistent path gives deterministic non-git error reason without escaping to outer repo.
	const missing = path.join(repo, "missing-subdir-xyz");
	const notGit = await findGitTopLevel(missing);
	assert.equal(notGit.ok, false);
	if (!notGit.ok) assert.match(notGit.reason, /not inside a git repository/);

	const wt1 = { path: path.join(repo, WORKTREE_DIR, "custom-1"), branch: "ea-custom-1", base: repo };
	const c1 = await createTaskWorktree(wt1);
	assert.equal(c1.ok, true);
	madeWorktreePaths.push(wt1.path);
	assert.equal(existsSync(wt1.path), true);

	// Duplicate worktree path refuses without deleting pre-existing directory.
	const c2 = await createTaskWorktree(wt1);
	assert.equal(c2.ok, false);
	assert.equal(existsSync(wt1.path), true);

	// Second worktree on new branch -> .git/info/exclude line stays deduplicated.
	const wt2 = { path: path.join(repo, WORKTREE_DIR, "custom-2"), branch: "ea-bad..branch", base: repo };
	const bad = await createTaskWorktree(wt2);
	assert.equal(bad.ok, false);
	assert.equal(existsSync(wt2.path), false, "failed worktree add cleans partial dir");

	const excludeFile = readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8");
	const excludeLines = excludeFile.split("\n").filter((l) => l.trim() === ".external-agent/");
	assert.equal(excludeLines.length, 1);
});

test("full start with isolate=true runs in created worktree, collects diffStat and lists retained worktrees", async () => {
	const repo = makeGitRepo();
	const prev = SESSION_DRIVERS.pi;
	const fake = new FakeDriver("implemented change in isolated worktree");
	SESSION_DRIVERS.pi = () => fake;
	restores.push(() => { SESSION_DRIVERS.pi = prev; });

	const sessionDir = path.join(tempDir("store"), "sess");
	const res = await runHubTool("external_agent_start", { agent: "pi", task: "edit in worktree", mode: "readonly", notify: "off", isolate: true }, { ownerId: "owner-w", cwd: repo, sessionDir });
	const taskId = (res.details.task as { taskId: string }).taskId;
	const task = tasks.get(taskId)!;
	const wtPath = task.worktree!.path;
	madeWorktreePaths.push(wtPath);
	assert.ok(wtPath.startsWith(path.join(repo, WORKTREE_DIR)), "worktree inside fixture repo, not our worktree");
	assert.equal(task.cwd, wtPath);
	assert.equal(task.archiveDir, sessionDir);

	// Worker writes a file in its worktree cwd, then settles.
	writeFileSync(path.join(wtPath, "README.md"), "changed in worktree\n");
	await new Promise((r) => setTimeout(r, 40));
	await task.finalizePromise;
	assert.equal(task.state, "done");
	assert.ok(task.worktree!.diffStat!.includes("uncommitted/untracked"));

	const detail = await runHubTool("external_agent_status", { taskId }, { ownerId: "owner-w", cwd: repo, sessionDir });
	assert.ok(detail.text.includes("worktree diff:"));
	const retained = await retainedWorktreesLine();
	assert.ok(retained && retained.startsWith("retained worktrees: "));
	assert.ok(retained!.includes(`ea-${path.basename(wtPath)}`));

	closeIdleSession(task);
});
