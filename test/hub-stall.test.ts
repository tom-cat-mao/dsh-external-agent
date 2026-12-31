import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { ADAPTERS } from "../src/adapters.ts";
import { shutdownHub, stallKind, stallNoticeDue, stallPhrase, stallTestApi, stopTask, tasks, validateDispatch } from "../src/hub/registry.ts";
import { STRUGGLE_MS, type Task } from "../src/hub/shared.ts";

const TMP_ROOT = path.join("/Users/tomcat/dsh-work", "dsh-external-agent", ".dev", "test-tmp");
const tempDirs: string[] = [];
afterEach(() => {
	shutdownHub();
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function bareTask(watchdogMs: number): Task {
	return {
		id: "stall-1", watchdogMs, lastEventAt: 1_000_000, lastMeaningfulEventAt: 1_000_000,
		meaningfulIntervals: [], events: [], lastWatchdogNoticeAt: 0, watchdogNotices: 0, state: "running",
	} as unknown as Task;
}

test("adaptive stall math: watchdog default, 8x median with floor/ceiling, quiet vs struggling precedence", () => {
	const t = bareTask(900_000);
	assert.equal(stallTestApi.effectiveMs(t), 900_000);
	assert.equal(stallKind(t, 1_000_000 + 899_999), null);
	assert.equal(stallKind(t, 1_000_000 + 900_000), "quiet");

	// >=5 samples with 60s median -> 8 * 60s = 480s effective threshold.
    t.meaningfulIntervals = [60_000, 60_000, 60_000, 60_000, 60_000];
    assert.equal(stallTestApi.effectiveMs(t), 480_000);
    t.meaningfulIntervals = [1_000, 1_000, 1_000, 1_000, 1_000];
    assert.equal(stallTestApi.effectiveMs(t), 180_000, "3m floor");
    t.meaningfulIntervals = [500_000, 500_000, 500_000, 500_000, 500_000];
    assert.equal(stallTestApi.effectiveMs(t), 900_000, "watchdog ceiling");
    t.meaningfulIntervals = [10_000, 20_000, 30_000, 40_000, 50_000, 60_000];
    assert.equal(stallTestApi.effectiveMs(t), 280_000, "even median averages middle two");
});

test("struggling vs quiet stall kinds and watchdogMs=0 disable", () => {
    const t = bareTask(60_000);
    const now = 2_000_000;
    t.lastEventAt = now - 1_000;
    t.lastMeaningfulEventAt = now - STRUGGLE_MS;
    assert.equal(stallTestApi.quiet(t, now), false);
    assert.equal(stallTestApi.struggling(t, now), true);
    assert.equal(stallKind(t, now), "struggling");
    assert.match(stallPhrase(t, "struggling", now), /only warnings\/errors for/);
    t.lastEventAt = now - 120_000;
    assert.equal(stallKind(t, now), "quiet", "silence outranks noise");
    t.watchdogMs = 0;
    assert.equal(stallKind(t, now), null, "watchdogMs 0 disables both");
    assert.match(stallPhrase(t, "quiet", now), /quiet for/);
});
test("stallNoticeDue spacing since last notice and anchor reset", () => {
    const t = bareTask(60_000);
    const now = t.lastEventAt + 120_000;
    assert.equal(stallNoticeDue(t, now, "quiet"), true);
    t.lastWatchdogNoticeAt = now;
    t.watchdogNotices = 1;
    assert.equal(stallNoticeDue(t, now + 59_999, "quiet"), false);
    assert.equal(stallNoticeDue(t, now + 60_000, "quiet"), true);
    t.watchdogNotices = 3;
    assert.equal(stallNoticeDue(t, now + 200_000, "quiet"), false, "3 notices cap streak");
    t.lastEventAt = now + 300_000;
    assert.equal(stallNoticeDue(t, now + 301_000, "quiet"), true, "new event anchor resets streak");
    assert.equal(t.watchdogNotices, 0);
});

test("validateDispatch enforces pi extension guards, mode ceiling, effort lists, pi-only options", () => {
    mkdirSync(TMP_ROOT, { recursive: true });
    const cwd = mkdtempSync(path.join(TMP_ROOT, "c1-val-"));
    tempDirs.push(cwd);
    const piRoExt = validateDispatch("pi", "readonly", cwd, undefined, cwd, { noExtensions: false });
    assert.equal(piRoExt.ok, false);
    if (!piRoExt.ok) assert.match(piRoExt.reason, /pi readonly cannot enable extensions/);
    const nonPiExt = validateDispatch("codex", "readonly", cwd, undefined, cwd, { extensions: ["foo"] });
    assert.equal(nonPiExt.ok, false);
    if (!nonPiExt.ok) assert.match(nonPiExt.reason, /extensions and noExtensions are pi-only/);
    const missingLocal = validateDispatch("pi", "write", cwd, undefined, cwd, { extensions: ["./definitely-missing-ext.ts"] });
    assert.equal(missingLocal.ok, false);

    const codexAdapter = ADAPTERS.codex;
    const savedMax = codexAdapter.maxMode;
    codexAdapter.maxMode = "readonly";
    try {
        const tooHigh = validateDispatch("codex", "write", cwd, undefined);
        assert.equal(tooHigh.ok, false);
        if (!tooHigh.ok) assert.match(tooHigh.reason, /codex is capped at "readonly" mode/);
    } finally {
        codexAdapter.maxMode = savedMax;
    }

    const qoderAdapter = ADAPTERS.qoder;
    const savedEfforts = qoderAdapter.supportedEfforts;

    (qoderAdapter as { supportedEfforts?: unknown }).supportedEfforts = undefined;
    try {
        const noEffort = validateDispatch("qoder", "readonly", cwd, "high");
        assert.equal(noEffort.ok, false);
        if (!noEffort.ok) assert.match(noEffort.reason, /qid|qoder has no reasoning-effort control/i);
    } finally {
        qoderAdapter.supportedEfforts = savedEfforts;
    }
});
test("stopTask one-shot path sends SIGTERM to child process and marks stopped", () => {
	const signals: string[] = [];
	const fakeProc = {
		exitCode: null,
		signalCode: null,
		kill(sig: string) {
			signals.push(sig);
			return true;
		},
	};
	const t = {
		id: "oneshot-test-1", state: "running", transport: "oneshot", proc: fakeProc,
		notified: false, ownerId: "o1",
	} as unknown as Task;
	tasks.set(t.id, t);
	assert.equal(stopTask(t), true);
	assert.equal(t.state, "stopped");
	assert.deepEqual(signals, ["SIGTERM"]);
	assert.equal(stopTask(t), false);
});