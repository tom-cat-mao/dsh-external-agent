import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { AgentEvent } from "../src/adapters.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import type { SessionDriver, SessionStartInput, SteerResult, TurnOutcome } from "../src/drivers/index.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import { isRelayPurpose, relayAnswerToTask, relayEnvelope, sliceUtf8 } from "../src/hub/reporting.ts";
import { pushEvent, shutdownHub, tasks, startTask } from "../src/hub/registry.ts";
import type { Task } from "../src/hub/shared.ts";

const TMP_ROOT = path.join("/Users/tomcat/dsh-work", "dsh-external-agent", ".dev", "test-tmp");
const tempDirs: string[] = [];
const restores: Array<() => void> = [];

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
    steers: string[] = [];
    followUps: string[] = [];
    private ev: Array<(e: AgentEvent) => void> = [];
    private end: Array<(o: TurnOutcome) => void> = [];
    buildArgv(i: SessionStartInput): string[] { return ["fake", i.mode]; }
    async start(_i: SessionStartInput): Promise<void> {}
    async steer(m: string): Promise<SteerResult> { this.steers.push(m); return { accepted: true, note: "queued" }; }
    async followUp(m: string): Promise<void> { this.followUps.push(m); }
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
    while (restores.length) restores.pop()!();
    while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function installPi(): void {
    const prev = SESSION_DRIVERS.pi;
    SESSION_DRIVERS.pi = () => new FakeSession();
    restores.push(() => { SESSION_DRIVERS.pi = prev; });
}

test("sliceUtf8 never cuts multi-byte characters and isRelayPurpose checks vocabulary", () => {
    const text = "a你b好c";
    assert.equal(sliceUtf8(text, 0, 2), "a");
    assert.equal(sliceUtf8(text, 0, 3), "a");
    assert.equal(sliceUtf8(text, 0, 4), "a你");
    assert.equal(sliceUtf8(text, 2, 2), "b");
    assert.equal(isRelayPurpose("reproduce"), true);
    assert.equal(isRelayPurpose("combine"), true);
    assert.equal(isRelayPurpose("challenge"), true);
    assert.equal(isRelayPurpose("merge"), false);
    assert.equal(isRelayPurpose(undefined), false);
});

async function settleLongSource(ownerId: string, cwd: string): Promise<Task> {
	const task = startTask("pi", "source", cwd, "readonly", "off", 60_000, undefined, undefined, { ownerId, archiveDir: path.join(cwd, "arc") });
	const d = task.driver as unknown as FakeSession;
	d.finish(`## Summary\nKey claim summary\n\n## Details\n${"src/foo.ts:10-12 key evidence ".repeat(300)}`);
	await task.finalizePromise;
	return task;
}

test("relay from archived source into settled target uses followUp and wraps relay envelope", async () => {
    installPi();
    const cwd = tempDir("relay1");
    const source = await settleLongSource("o", cwd);
    assert.ok(source.archives && source.archives.length === 1, "long source archived");
    const target = startTask("pi", "target", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "o" });
    const td = target.driver as unknown as FakeSession;
    td.finish("target initial answer");
    await target.finalizePromise;
    assert.equal(target.state, "done");

    const r = await relayAnswerToTask({ taskId: target.id, fromTaskId: source.id, message: "ignored user text", purpose: "combine", length: 300 }, "o");
    const d = r.details as Record<string, unknown>;
    assert.equal(d.relayed, true);
    assert.equal(d.via, "followUp");
    assert.equal(d.purpose, "combine");
    assert.equal(d.hop, 1);
    assert.equal(d.bytes, 300);
    assert.equal(d.archiveId, source.archives![0].id);
    assert.match(String(d.sha256), /^[0-9a-f]{64}$/);
    assert.equal(td.followUps.length, 1);
    const sent = td.followUps[0]!;
    assert.ok(sent.includes(`from: ${source.id}`));
    assert.ok(sent.includes(`to: ${target.id}`));
    assert.ok(sent.includes("purpose: combine"));
    assert.ok(sent.includes("You are answering another worker"));
    assert.ok(r.content[0]!.text.includes("was not sent"));
});

test("relay into running target steers and refuses bad hop/state/purpose/self", async () => {
    installPi();
    const cwd = tempDir("relay2");
    const source = startTask("pi", "src", cwd, "readonly", "off", 60_000, undefined, undefined, { ownerId: "o" });
    const sd = source.driver as unknown as FakeSession;
    sd.finish("settled source body src/a.ts:5");
    await source.finalizePromise;
    assert.equal(source.state, "done");

    const runningTarget = startTask("pi", "dst", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "o" });
    const rt = runningTarget.driver as unknown as FakeSession;
    assert.equal(runningTarget.state, "running");
    const r1 = await relayAnswerToTask({ taskId: runningTarget.id, fromTaskId: source.id, purpose: "challenge" }, "o");
    const d1 = r1.details as Record<string, unknown>;
    assert.equal(d1.relayed, true);
    assert.equal(d1.via, "steer");
    assert.equal(rt.steers.length, 1);
    assert.ok(rt.steers[0]!.includes("purpose: challenge"));
    assert.equal(runningTarget.relayDepth, 1);
    assert.equal(runningTarget.relaysReceived, 1);
    assert.deepEqual(d1.anchors, ["src/a.ts:5"]);

    const rSelf = await relayAnswerToTask({ taskId: source.id, fromTaskId: source.id }, "o");
    assert.match(rSelf.content[0]!.text, /cannot relay to itself/);

    source.relayDepth = 2;
    const rHop = await relayAnswerToTask({ taskId: runningTarget.id, fromTaskId: source.id }, "o");
    assert.match(rHop.content[0]!.text, /hops from the coordinator/);
    source.relayDepth = 0;

    const rPurpose = await relayAnswerToTask({ taskId: runningTarget.id, fromTaskId: source.id, purpose: "bogus" }, "o");
    assert.match(rPurpose.content[0]!.text, /purpose must be reproduce, combine or challenge/);

    const rRunningSrc = await relayAnswerToTask({ taskId: source.id, fromTaskId: runningTarget.id }, "o");
    assert.match(rRunningSrc.content[0]!.text, /is still running, so it has no settled answer to relay/);
});

test("relayEnvelope anchors cap at 12 and steer/reclaim guards refuse cleanly", async () => {
    const src = { id: "s1", cwd: process.cwd() } as unknown as Task;
    const dst = { id: "d1", cwd: process.cwd() } as unknown as Task;
    const many = Array.from({ length: 20 }, (_, i) => `src/file${i}.ts:${i + 1}`).join(" ");
    const env = await relayEnvelope(src, dst, "reproduce", many);
    assert.equal(env.anchors.length, 12);
    assert.ok(env.text.includes("purpose: reproduce"));

    installPi();
    const cwd = tempDir("relay-guards");
    const s = startTask("pi", "s", cwd, "readonly", "off", 60_000, undefined, undefined, { ownerId: "o" });
    (s.driver as unknown as FakeSession).finish("short answer");
    await s.finalizePromise;
    const t = startTask("pi", "t", cwd, "readonly", "off", 60_000, undefined, undefined, { ownerId: "o" });
    (t.driver as unknown as FakeSession).finish("t done");
    await t.finalizePromise;
    (t.driver as unknown as FakeSession).alive = false;
    t.sessionAlive = false;
    const rr = await relayAnswerToTask({ taskId: t.id, fromTaskId: s.id }, "o");
    assert.match(rr.content[0]!.text, /has been reclaimed/);

    const t2 = startTask("pi", "t2", cwd, "readonly", "steer", 60_000, undefined, undefined, { ownerId: "o" });
    Object.defineProperty(t2.driver, "steerUnavailableReason", { value: "pending init", configurable: true });
    const rs = await relayAnswerToTask({ taskId: t2.id, fromTaskId: s.id }, "o");
    assert.match(rs.content[0]!.text, /cannot be steered: pending init/);
});
