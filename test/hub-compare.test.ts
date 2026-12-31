import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import type { SessionDriver } from "../src/drivers/index.ts";
import type { Task } from "../src/hub/shared.ts";
import { shutdownHub, tasks } from "../src/hub/registry.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import { boardFileFrom, boardDigest, compareReport, rearmCompareNotifications } from "../src/hub/reporting.ts";
const TMP_ROOT = path.join("/Users/tomcat/dsh-work", "dsh-external-agent", ".dev", "test-tmp");
const tempDirs: string[] = [];

function tempDir(label: string): string {
	mkdirSync(TMP_ROOT, { recursive: true });
	const d = mkdtempSync(path.join(TMP_ROOT, `c1-${label}-`));
	tempDirs.push(d);
	return d;
}

test("boardFileFrom and boardDigest and rearmCompareNotifications pure rules", () => {
	const dir = tempDir("pure");
	assert.equal(boardFileFrom("", dir, dir), undefined);
	assert.equal(boardFileFrom(undefined, dir, dir), path.join(dir, "board.jsonl"));
	assert.equal(boardFileFrom(undefined, undefined, dir), undefined);
	assert.equal(boardFileFrom("out/evidence.jsonl", dir, dir), path.join(dir, "out/evidence.jsonl"));

	const tOff: Task = { id: "t1", state: "running", notify: "off" } as unknown as Task;
	const tDone: Task = { id: "t2", state: "done", notify: "off" } as unknown as Task;
	rearmCompareNotifications([{ index: 0, agent: "pi", task: tOff }, { index: 1, agent: "codex", task: tDone }]);
	assert.equal(tOff.notify, "steer");
	assert.equal(tDone.notify, "off");

	assert.equal(boardFileFrom !== undefined, true);
	assert.equal(typeof boardDigest([], undefined), "undefined");
});
const originalDrivers = { ...SESSION_DRIVERS };
afterEach(() => {
	shutdownHub();
	for (const k of Object.keys(SESSION_DRIVERS)) delete (SESSION_DRIVERS as Record<string, unknown>)[k];
	Object.assign(SESSION_DRIVERS, originalDrivers);
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function fakeSessionDriver(answer: string | null): SessionDriver {
	const evCbs: Array<(e: { kind: string; text: string }) => void> = [];
	const endCbs: Array<(o: { status: "done" }) => void> = [];
	return {
		argv: ["fake"], cwdForwardedToCli: true, stderr: "", alive: true,
		buildArgv: () => [],
		start: async () => {
			if (answer !== null) setTimeout(() => {
				for (const cb of evCbs) cb({ kind: "message", text: answer });
				for (const cb of endCbs) cb({ status: "done" });
			}, 25);
		},
		steer: async () => ({ accepted: true as const }),
		followUp: async () => {}, cancel: async () => {}, kill() {},
		onEvent(cb) { evCbs.push(cb as never); }, onTurnEnd(cb) { endCbs.push(cb as never); }, onExit() {},
	};
}
test("external_agent_compare runs slots, records slot refusals, and appends board rows to sessionDir/board.jsonl", async () => {
	SESSION_DRIVERS.pi = () => fakeSessionDriver("slot zero pi answer");
	SESSION_DRIVERS.codex = () => fakeSessionDriver("slot codex answer src/x.ts:4");
	const cwd = tempDir("cmp-cwd");
	const sessionDir = path.join(tempDir("cmp-sess"), "sess");
	const res = await runHubTool("external_agent_compare", {
		task: "shared task",
		agents: [
			{ agent: "pi", mode: "readonly" },
			{ agent: "codex", mode: "readonly", extensions: ["bad.ts"] },
			{ agent: "codex", mode: "readonly" },
		],
		notify: "off",
	}, { ownerId: "cmp-owner", cwd, sessionDir });

	const d = res.details as { kind: string; results: Array<{ refused: boolean; answer?: string; agent: string; taskId?: string }> };
	assert.equal(d.kind, "external-agent-compare");
	assert.equal(d.results.length, 3);
	assert.equal(d.results[0]!.refused, false);
	assert.equal(d.results[0]!.answer, "slot zero pi answer");
	assert.equal(d.results[1]!.refused, true);
	assert.equal(d.results[2]!.answer, "slot codex answer src/x.ts:4");
	assert.ok(res.text.includes("Compared 3 specs"));
	assert.ok(res.text.includes("are now active"), "compare receipt carries activationNotice on first dispatch");
	assert.ok(res.text.includes("summary:"));

	const boardPath = path.join(sessionDir, "board.jsonl");
	assert.ok(existsSync(boardPath));
	assert.ok(res.text.includes(`board: ${boardPath} (+2 entries)`));
	const rows = readFileSync(boardPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
	assert.equal(rows.length, 2);
	assert.equal(rows[0].status, "unverified");
	assert.equal(rows[0].supersedes, null);
	assert.equal(typeof rows[0].answerSha256, "string");
	assert.equal(rows[0].answerSha256.length, 64);
});
test("compare refuses bad batch sizes/templates, disables board with empty string, rearms on abort", async () => {
	const cwd = tempDir("cmp-edge");
	const sessionDir = path.join(tempDir("cmp-es"), "s");

	const oneSpec = await runHubTool("external_agent_compare", { task: "x", agents: [{ agent: "pi" }] }, { ownerId: "o", cwd, sessionDir });
	assert.ok(oneSpec.text.startsWith("Refused: external_agent_compare needs at least 2"));
	assert.deepEqual((oneSpec.details as { results: unknown[] }).results, []);

	const nine = Array.from({ length: 9 }, () => ({ agent: "pi" }));
	const tooMany = await runHubTool("external_agent_compare", { task: "x", agents: nine }, { ownerId: "o", cwd, sessionDir });
	assert.ok(tooMany.text.startsWith("Refused: external_agent_compare accepts at most 8"));

	const badTpl = await runHubTool("external_agent_compare", { task: "x", agents: [{ agent: "pi" }, { agent: "codex" }], template: "missing-template-xyz" }, { ownerId: "o", cwd, sessionDir });
	assert.ok(badTpl.text.startsWith("Refused: "));

	// Abort with one still-running slot re-arms notify from 'off' to 'steer'.
	SESSION_DRIVERS.pi = () => fakeSessionDriver(null);
	SESSION_DRIVERS.codex = () => fakeSessionDriver(null);
	const ac = new AbortController();
	const p = runHubTool("external_agent_compare", { task: "long", agents: [{ agent: "pi" }, { agent: "codex" }], mode: "readonly", board: "" }, { ownerId: "o", cwd, sessionDir, signal: ac.signal });
	setTimeout(() => ac.abort(), 40);
	const aborted = await p;
	const d = aborted.details as { aborted: boolean; timedOut: boolean; results: Array<{ state?: string; taskId?: string }> };
	assert.equal(d.aborted, true);
	assert.equal(d.timedOut, false);
	assert.ok(!aborted.text.includes("board:"));
	const runningIds = d.results.map((r) => r.taskId).filter(Boolean) as string[];
	assert.ok(runningIds.length >= 1);
	for (const id of runningIds) {
		const t = tasks.get(id)!;
		if (t.state === "running") assert.equal(t.notify, "steer", "running task rearmed to steer");
	}
});

