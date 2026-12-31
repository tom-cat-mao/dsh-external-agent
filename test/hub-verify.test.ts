import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import { finalizeHooks, shutdownHub, tasks, verifyLine } from "../src/hub/registry.ts";
import { verifyExec } from "../src/platform/verify-exec.ts";
import type { Task, VerifyResult } from "../src/hub/shared.ts";

const TMP_ROOT = path.join("/Users/tomcat/dsh-work", "dsh-external-agent", ".dev", "test-tmp");
const tempDirs: string[] = [];
const restores: Array<() => void> = [];

function tempDir(label: string): string {
	mkdirSync(TMP_ROOT, { recursive: true });
	const d = mkdtempSync(path.join(TMP_ROOT, `c1-${label}-`));
	tempDirs.push(d);
	return d;
}

const originalExec = finalizeHooks.exec;

afterEach(() => {
	shutdownHub();
	finalizeHooks.exec = originalExec;
	while (restores.length) restores.pop()!();
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

test("verifyExec resolves exit 0, non-zero codes without throwing, and kills timed-out process groups", async () => {
	const cwd = tempDir("exec");
	const ok = await verifyExec("bash", ["-lc", "printf hello-out"], { cwd, timeout: 5_000 });
	assert.equal(ok.code, 0);
	assert.equal(ok.stdout, "hello-out");

	const fail = await verifyExec("bash", ["-lc", "printf out-part; printf err-part >&2; exit 7"], { cwd, timeout: 5_000 });
	assert.equal(fail.code, 7);
	assert.equal(fail.stdout, "out-part");
	assert.match(fail.stderr, /err-part/);

	const t0 = Date.now();
	const timedOut = await verifyExec("bash", ["-lc", "sleep 30 & sleep 30"], { cwd, timeout: 350 });
	const elapsed = Date.now() - t0;
	assert.ok(elapsed < 4_000, `timeout took too long: ${elapsed}ms`);
	assert.notEqual(timedOut.code, 0);
	assert.match(timedOut.stderr, /timed out/);
});
import type { SessionDriver } from "../src/drivers/index.ts";

function fakeDriverWithAnswer(answer: string): SessionDriver {
	const ev: Array<(e: { kind: string; text: string }) => void> = [];
	const end: Array<(o: { status: "done" }) => void> = [];
	return {
		argv: ["fake"],
		cwdForwardedToCli: true,
		stderr: "",
		alive: true,
		buildArgv: () => [],
		start: async () => {
			setTimeout(() => {
				for (const cb of ev) cb({ kind: "message", text: answer });
				for (const cb of end) cb({ status: "done" });
			}, 15);
		},
		steer: async () => ({ accepted: true as const }),
		followUp: async () => {},
		cancel: async () => {},
		kill() {},
		onEvent(cb) { ev.push(cb as (e: { kind: string; text: string }) => void); },
		onTurnEnd(cb) { end.push(cb as (o: { status: "done" }) => void); },
		onExit() {},
	};
}

async function startAndAwaitFinalize(taskText: string, mode: "readonly" | "write", answer: string, extra: Record<string, unknown> = {}) {
	const prevPi = SESSION_DRIVERS.pi;
	SESSION_DRIVERS.pi = () => fakeDriverWithAnswer(answer);
	restores.push(() => { SESSION_DRIVERS.pi = prevPi; });
	const cwd = tempDir("verify-cwd");
	const sessionDir = path.join(cwd, "sess");
	const params = { agent: "pi", task: taskText, mode, notify: "off", ...extra };
	const r = await runHubTool("external_agent_start", params, { ownerId: "o", cwd, sessionDir });
	const taskId = (r.details.task as { taskId: string }).taskId;
	const task = tasks.get(taskId)!;
	for (let i = 0; i < 100 && !task.finalizePromise; i++) {
		await new Promise((r) => setTimeout(r, 5));
	}
	await task.finalizePromise;
	return task;
}

test("caller verify.command executes even on readonly tasks and shows in status detailReport and push", async () => {
	const calls: Array<{ command: string; args: string[]; cwd: string; timeout: number }> = [];
	finalizeHooks.exec = async (command, args, options) => {
		calls.push({ command, args, cwd: options.cwd, timeout: options.timeout });
		return verifyExec(command, args, options);
	};
	const task = await startAndAwaitFinalize("implement", "readonly", "answer text", { verify: { command: "echo VERIFY_OUT && exit 4", timeoutSeconds: 7 } });
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.command, "bash");
	assert.deepEqual(calls[0]!.args, ["-lc", "echo VERIFY_OUT && exit 4"]);
	assert.equal(calls[0]!.timeout, 7_000);
	assert.equal(task.verifyResult?.exitCode, 4);
	assert.ok(task.verifyResult?.outputTail.includes("VERIFY_OUT"));

	const st = await runHubTool("external_agent_status", { taskId: task.id }, { ownerId: "o", cwd: task.cwd, sessionDir: task.archiveDir! });
	assert.ok(st.text.includes("verify:"));
	assert.ok(st.text.includes("verify output tail:"));
	assert.ok(st.text.includes("VERIFY_OUT"));
	assert.equal(verifyLine({ command: "x", exitCode: null, outputTail: "", durationMs: 0, skipped: "no reason" }), "verify: `x` — skipped (no reason)");
	assert.equal(verifyLine({ command: "npm test", exitCode: 0, outputTail: "ok", durationMs: 1200 }), "verify: `npm test` — exit 0 in 1s");
});

test("worker-declared verify is skipped on readonly and executed on write mode", async () => {
	const suggested = "## Summary\ns\n\n## Suggested verify command\n```bash\necho SELF_CHECK\n```\n";
	const roTask = await startAndAwaitFinalize("ro task", "readonly", suggested);
	assert.equal(roTask.verifyResult?.exitCode, null);
	assert.match(roTask.verifyResult?.skipped ?? "", /worker-declared commands are not executed for readonly tasks/);

	const wBase = tempDir("verify-w");
	const wCwd = path.join(wBase, "w1");
	mkdirSync(wCwd, { recursive: true });
	const prevPi = SESSION_DRIVERS.pi;
	SESSION_DRIVERS.pi = () => fakeDriverWithAnswer(suggested);
	restores.push(() => { SESSION_DRIVERS.pi = prevPi; });
	const wr = await runHubTool("external_agent_start", { agent: "pi", task: "w task", mode: "write", notify: "off", cwd: wCwd }, { ownerId: "o", cwd: wCwd, sessionDir: path.join(wBase, "sess") });
	const wtId = (wr.details.task as { taskId: string }).taskId;
	const wTask = tasks.get(wtId)!;
	for (let i = 0; i < 100 && !wTask.finalizePromise; i++) {
		await new Promise((r) => setTimeout(r, 5));
	}
	await wTask.finalizePromise;
	assert.equal(wTask.verifyResult?.exitCode, 0, `expected exit 0, got ${JSON.stringify(wTask.verifyResult)}`);
	assert.ok(wTask.verifyResult?.outputTail.includes("SELF_CHECK"));
	const unusedVar: VerifyResult | undefined = wTask.verifyResult;
	void unusedVar;
});
