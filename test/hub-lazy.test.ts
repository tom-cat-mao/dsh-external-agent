import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";
import type { SessionDriver } from "../src/drivers/index.ts";
import { runHubTool } from "../src/platform/tool-runner.ts";
import { toolListHooks } from "../src/platform/tool-list-hooks.ts";
import { getActiveToolNamesForOwner, setOwnerLazyParking, shutdownHub } from "../src/hub/registry.ts";
import { LAZY_ACTIVATION_NOTICE } from "../src/hub/reporting.ts";
import { LAZY_TOOL_NAMES } from "../src/hub/shared.ts";
import { ALWAYS_ON_TOOL_NAMES, EXTERNAL_AGENT_TOOL_NAMES } from "../src/ui-types.ts";

const TMP_ROOT = path.join("/Users/tomcat/dsh-work", "dsh-external-agent", ".dev", "test-tmp");
const lists = new Map<string, string[]>();
const writeCounts = new Map<string, number>();
const tempDirs: string[] = [];
let prevPiFactory: (() => SessionDriver) | undefined;

function tempDir(label: string): string {
	mkdirSync(TMP_ROOT, { recursive: true });
	const d = mkdtempSync(path.join(TMP_ROOT, `c1-${label}-`));
	tempDirs.push(d);
	return d;
}

function setupHostLists(): void {
	lists.clear();
	writeCounts.clear();
	prevPiFactory = SESSION_DRIVERS.pi;
	SESSION_DRIVERS.pi = () => ({
		argv: ["fake"],
		cwdForwardedToCli: true,
		stderr: "",
		alive: true,
		buildArgv: () => [],
		start: async () => {},
		steer: async () => ({ accepted: true }),
		followUp: async () => {},
		cancel: async () => {},
		kill() {},
		onEvent() {},
		onTurnEnd() {},
		onExit() {},
	});
	toolListHooks.forOwner = (ownerId: string) => {
		if (!lists.has(ownerId)) return undefined;
		return {
			getActiveTools: () => [...lists.get(ownerId)!],
			setActiveTools: (names: string[]) => {
				lists.set(ownerId, [...names]);
				writeCounts.set(ownerId, (writeCounts.get(ownerId) ?? 0) + 1);
			},
		};
	};
}

afterEach(() => {
	shutdownHub();
	toolListHooks.forOwner = undefined;
	SESSION_DRIVERS.pi = prevPiFactory;
	lists.clear();
	writeCounts.clear();
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

test("per-owner lazy activation: owner A's first dispatch activates only A and announces once", async () => {
	setupHostLists();
	lists.set("A", [...EXTERNAL_AGENT_TOOL_NAMES, "bash"]);
	lists.set("B", [...EXTERNAL_AGENT_TOOL_NAMES, "bash"]);

	setOwnerLazyParking("A", true);
	setOwnerLazyParking("B", true);
	const expectedParked = [...ALWAYS_ON_TOOL_NAMES, "bash"];
	assert.deepEqual(lists.get("A"), expectedParked);
	assert.deepEqual(lists.get("B"), expectedParked);

	// Nothing to park: no redundant setActiveTools write.
	setOwnerLazyParking("A", true);
	assert.equal(writeCounts.get("A"), 1);

	const cwdA = tempDir("lazyA");
	const cwdB = tempDir("lazyB");
	const firstA = await runHubTool("external_agent_start", { agent: "pi", task: "a1", mode: "readonly", notify: "off" }, { ownerId: "A", cwd: cwdA, sessionDir: path.join(cwdA, "s") });
	assert.ok(firstA.text.includes(LAZY_ACTIVATION_NOTICE), "A's activating dispatch announces tools");
	for (const name of LAZY_TOOL_NAMES) {
		assert.ok(lists.get("A")!.includes(name), `A active has ${name}`);
		assert.equal(lists.get("B")!.includes(name), false, `B still parked: ${name}`);
	}
	assert.ok(lists.get("A")!.includes("bash"), "non-hub tool preserved");

	const secondA = await runHubTool("external_agent_start", { agent: "pi", task: "a2", mode: "readonly", notify: "off" }, { ownerId: "A", cwd: cwdA, sessionDir: path.join(cwdA, "s") });
	assert.equal(secondA.text.includes(LAZY_ACTIVATION_NOTICE), false, "second dispatch for A does not announce again");

	const firstB = await runHubTool("external_agent_start", { agent: "pi", task: "b1", mode: "readonly", notify: "off" }, { ownerId: "B", cwd: cwdB, sessionDir: path.join(cwdB, "s") });
	assert.ok(firstB.text.includes(LAZY_ACTIVATION_NOTICE), "B has its own activation once");
	assert.ok(lists.get("B")!.every((n) => n !== "unused"));
	for (const name of LAZY_TOOL_NAMES) assert.ok(lists.get("B")!.includes(name));
});

test("setOwnerLazyParking(false) activates all 7 without notice; refusal does not activate; fallback lists", async () => {
	setupHostLists();
	lists.set("C", [...ALWAYS_ON_TOOL_NAMES]);
	setOwnerLazyParking("C", true);

	// park=false -> all 7 active, no notice on subsequent dispatch.
	lists.set("C", [...ALWAYS_ON_TOOL_NAMES]);
	setOwnerLazyParking("C", false);
	for (const name of EXTERNAL_AGENT_TOOL_NAMES) assert.ok(lists.get("C")!.includes(name));
	assert.deepEqual(getActiveToolNamesForOwner("C").slice().sort(), [...EXTERNAL_AGENT_TOOL_NAMES].sort());

	const cwdC = tempDir("lazyC");
	const dispatchC = await runHubTool("external_agent_start", { agent: "pi", task: "c1", mode: "readonly", notify: "off" }, { ownerId: "C", cwd: cwdC, sessionDir: path.join(cwdC, "s") });
	assert.equal(dispatchC.text.includes(LAZY_ACTIVATION_NOTICE), false, "already-active tools not announced as newly added");

	// Refusal before dispatch does not activate lazy four.
	lists.set("D", [...ALWAYS_ON_TOOL_NAMES]);
	setOwnerLazyParking("D", true);
	const missingCwd = path.join(cwdC, "nonexistent-subdir");
	const refused = await runHubTool("external_agent_start", { agent: "pi", task: "d1", isolate: true, cwd: missingCwd }, { ownerId: "D", cwd: missingCwd, sessionDir: path.join(cwdC, "ds") });
	assert.equal(refused.details.refused, true);
	for (const name of LAZY_TOOL_NAMES) assert.equal(lists.get("D")!.includes(name), false);

	// Without toolListHooks.forOwner: default fallback names reflect parking state.
	toolListHooks.forOwner = undefined;
	assert.deepEqual(getActiveToolNamesForOwner("unseen").sort(), [...ALWAYS_ON_TOOL_NAMES].sort());
	setOwnerLazyParking("unseen", false);
	assert.deepEqual(getActiveToolNamesForOwner("unseen").sort(), [...EXTERNAL_AGENT_TOOL_NAMES].sort());
});
