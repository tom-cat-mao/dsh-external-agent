import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentEvent } from "../src/adapters.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import type { SessionDriver, SessionStartInput, SteerResult, TurnOutcome } from "../src/drivers/index.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import { presentAnswer, shutdownHub, tasks } from "../src/hub/registry.ts";
import type { Task } from "../src/hub/shared.ts";

const TMP_ROOT = path.join("/Users/tomcat/dsh-work", "dsh-external-agent", ".dev", "test-tmp");
const tempDirs: string[] = [];
const drivers: FakeSession[] = [];

function tempDir(label: string): string {
    mkdirSync(TMP_ROOT, { recursive: true });
    const d = mkdtempSync(path.join(TMP_ROOT, `c1-${label}-`));
    tempDirs.push(d);
    return d;
}

class FakeSession implements SessionDriver {
    argv = ["fake"];
    cwdForwardedToCli = true;
    stderr = "";
    alive = true;
    private ev: Array<(e: AgentEvent) => void> = [];
    private end: Array<(o: TurnOutcome) => void> = [];
    buildArgv(i: SessionStartInput): string[] { return ["fake", i.mode]; }
    async start(_i: SessionStartInput): Promise<void> {}
    async steer(_m: string): Promise<SteerResult> { return { accepted: true }; }
    async followUp(_m: string): Promise<void> {}
    async cancel(): Promise<void> {}
    kill(): void { this.alive = false; }
    onEvent(cb: (e: AgentEvent) => void): void { this.ev.push(cb); }
    onTurnEnd(cb: (o: TurnOutcome) => void): void { this.end.push(cb); }
    onExit(_cb: (c: number | null) => void): void {}
    finish(text: string): void {
        for (const cb of this.ev) cb({ kind: "message", text });
        for (const cb of this.end) cb({ status: "done" });
    }
}

afterEach(() => {
    shutdownHub();
    while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
    drivers.length = 0;
});

function installPi(): void {
    SESSION_DRIVERS.pi = () => {
        const d = new FakeSession();
        drivers.push(d);
        return d;
    };
}

test("archives store under <sessionDir>/answers and status offset recalls latest turn", async () => {
    installPi();
    const base = tempDir("arch");
    const sessionDir = path.join(base, "owner-session");
    const start = await runHubTool("external_agent_start", { agent: "pi", task: "write long", mode: "readonly", notify: "off" }, { ownerId: "owner-arch", cwd: base, sessionDir });
    const taskId = (start.details.task as { taskId: string }).taskId;
    const task = tasks.get(taskId)!;
    assert.equal(task.archiveDir, sessionDir);

    const turn1 = "## Summary\nTurn1 summary line\n\n## Details\n" + "alpha turn1 body line\n".repeat(400);
    drivers[0]!.finish(turn1);
    await task.finalizePromise;
    assert.equal(task.archives?.length, 1);
    const path0 = path.join(sessionDir, "answers", `${taskId}-turn0.md`);
    assert.equal(task.archives![0]!.filePath, path0);
    assert.equal(readFileSync(path0, "utf8").startsWith("## Summary"), true);

    const presented1 = presentAnswer(task, 50_000);
    assert.equal(presented1.truncated, false);
    assert.ok(presented1.text.includes("Turn1 summary line"));
    assert.ok(presented1.text.includes(`recall: external_agent_status({taskId: "${taskId}", offset})`));
});


test("follow-up second turn archives turn1 file and status offset pages latest turn", async () => {
    installPi();
    const base = tempDir("arch2");
    const sessionDir = path.join(base, "sess");
    const start = await runHubTool("external_agent_start", { agent: "pi", task: "multi", mode: "readonly", notify: "off" }, { ownerId: "owner-A", cwd: base, sessionDir });
    const taskId = (start.details.task as { taskId: string }).taskId;
    const task = tasks.get(taskId)!;
    const turn1 = "turn one unique line\n" + "body1\n".repeat(1000);
    drivers[0]!.finish(turn1);
    await task.finalizePromise;

    const fu = await runHubTool("external_agent_follow_up", { taskId, message: "second" }, { ownerId: "owner-A", cwd: base, sessionDir });
    assert.equal((fu.details as { continued: boolean }).continued, true);
    const turn2 = ("SECOND_TURN_LINE " + "z".repeat(100) + "\n").repeat(50);
    drivers[0]!.finish(turn2);
    await task.finalizePromise;
    assert.equal(task.archives?.length, 2);
    const path1 = path.join(sessionDir, "answers", `${taskId}-turn1.md`);
    assert.equal(task.archives![1]!.filePath, path1);
    assert.equal(readFileSync(path1, "utf8"), turn2.trim());

    const page = await runHubTool("external_agent_status", { taskId, offset: 0 }, { ownerId: "owner-A", cwd: base, sessionDir });
    assert.ok(page.page);
    assert.equal(page.page!.eof, true);
    assert.ok(page.page!.text.startsWith("SECOND_TURN_LINE"));
    assert.equal(page.page!.text.includes("turn one unique line"), false);
    assert.equal(page.page!.text, turn2.trim());

    // Non-archived answer offset recall message and no page payload.
    const s2 = await runHubTool("external_agent_start", { agent: "pi", task: "short", mode: "readonly", notify: "off", cwd: path.join(base, "short-cwd") }, { ownerId: "owner-A", cwd: base, sessionDir });
    const shortId = (s2.details.task as { taskId: string }).taskId;
    const shortTask = tasks.get(shortId)!;
    drivers[1]!.finish("tiny answer");
    await shortTask.finalizePromise;
    const noArch = await runHubTool("external_agent_status", { taskId: shortId, offset: 0 }, { ownerId: "owner-A", cwd: base, sessionDir });
    assert.equal(noArch.text, `No archived answer for ${shortId} (answer stayed inline; use external_agent_status without offset).`);
    assert.equal(noArch.page, undefined);
});


test("archive write failure fails open to inline answer with archiveError note", async () => {
    installPi();
    const base = tempDir("arch-fail");
    const blockerFile = path.join(base, "not-a-directory");
    writeFileSync(blockerFile, "regular file");
    const start = await runHubTool("external_agent_start", { agent: "pi", task: "fail open", mode: "readonly", notify: "off" }, { ownerId: "o", cwd: base, sessionDir: path.join(base, "sess") });
    const taskId = (start.details.task as { taskId: string }).taskId;
    const task = tasks.get(taskId)!;
    task.archiveDir = blockerFile;
    drivers[0]!.finish("UNIQUE_HEAD_SENTINEL " + "content ".repeat(800));
    await task.finalizePromise;
    assert.equal(task.archives, undefined);
    assert.equal(typeof task.archiveError, "string");
    const detail = await runHubTool("external_agent_status", { taskId }, { ownerId: "o", cwd: base, sessionDir: path.join(base, "sess") });
    assert.ok(detail.text.includes("[archive unavailable:"));
    assert.ok(detail.text.includes("UNIQUE_HEAD_SENTINEL"));
});
