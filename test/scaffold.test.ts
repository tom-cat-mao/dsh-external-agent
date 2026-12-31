import test from "node:test";
import assert from "node:assert/strict";
import { EXTERNAL_AGENT_TOOL_NAMES, LAZY_TOOL_NAMES, ALWAYS_ON_TOOL_NAMES } from "../src/ui-types.ts";
import { taskSnapshot, INHERITED_ENVIRONMENT_NOTICE } from "../src/hub/shared.ts";
import { createMeter } from "../src/meter.ts";
import { resolveModel } from "../src/model-resolve.ts";
import type { Task } from "../src/hub/shared.ts";

test("tool name surface has 7 unique external_agent tools with 3 always-on and 4 lazy", () => {
	assert.equal(EXTERNAL_AGENT_TOOL_NAMES.length, 7);
	assert.equal(new Set(EXTERNAL_AGENT_TOOL_NAMES).size, 7);
	assert.equal(ALWAYS_ON_TOOL_NAMES.length + LAZY_TOOL_NAMES.length, 7);
	for (const name of [...ALWAYS_ON_TOOL_NAMES, ...LAZY_TOOL_NAMES]) {
		assert.ok((EXTERNAL_AGENT_TOOL_NAMES as readonly string[]).includes(name));
	}
});

test("taskSnapshot carries ownerId and dispatch notice is dsh-branded", () => {
	const base = {
		id: "pi-1",
		ownerId: "sess-1",
		agent: "pi",
		task: "hello",
		cwd: "/tmp",
		mode: "readonly",
		dispatch: { environment: INHERITED_ENVIRONMENT_NOTICE, argv: [], cwd: "/tmp", notify: "steer" } as unknown as Task["dispatch"],
		state: "running",
		proc: null,
		transport: "session",
		answerStartIndex: 0,
		sessionAlive: true,
		startedAt: 1000,
		lastEventAt: 1000,
		lastMeaningfulEventAt: 1000,
		meaningfulIntervals: [],
		events: [],
		stderr: "",
		exitCode: null,
		notify: "steer",
		notified: false,
	} as unknown as Task;
	const snap = taskSnapshot(base);
	assert.equal(snap.ownerId, "sess-1");
	assert.equal(INHERITED_ENVIRONMENT_NOTICE, "inherited from DSH process; values hidden");
});

test("pure leaves meter and model-resolve import cleanly without pi packages", () => {
	const meter = createMeter();
	assert.ok(meter);
	const result = resolveModel("deepseek", [{ value: "provider/deepseek", label: "provider/deepseek" }]);
	assert.equal(result.ok, true);
});
