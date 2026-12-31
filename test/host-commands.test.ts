import test from "node:test";
import assert from "node:assert/strict";
import type { Context } from "@deepseek-ai/cordis";
import type { CommandDefinition, CommandResult } from "@deepseek-ai/dsh-commands";
import { registerExternalCommands, EXTERNAL_AGENTS_USAGE } from "../src/platform/commands.ts";
import { sessionDirForOwner } from "../src/platform/host-bridge.ts";
import type { Task } from "../src/hub/shared.ts";
import type { RunToolContext, RunToolResult } from "../src/platform/tool-runner.ts";

interface RecordedCall {
	name: string;
	params: Record<string, unknown>;
	ctx: RunToolContext;
}

function setup(overrides?: {
	runToolImpl?: (name: string, params: Record<string, unknown>) => RunToolResult | Promise<RunToolResult>;
	ownedTask?: Task;
	closeResult?: boolean;
	cwd?: string;
}) {
	const defs: CommandDefinition[] = [];
	const disposedNames: string[] = [];
	const calls: RecordedCall[] = [];
	const closedTasks: Task[] = [];
	const fakeCtx = {
		workingDirectory: { get: () => overrides?.cwd ?? "/work/project" },
		commands: {
			register(def: CommandDefinition) {
				defs.push(def);
				return () => {
					disposedNames.push(def.name);
				};
			},
		},
	} as unknown as Context;

	const disposer = registerExternalCommands({
		ctx: fakeCtx,
		runTool: async (name, params, ctx) => {
			calls.push({ name, params, ctx });
			if (overrides?.runToolImpl) return overrides.runToolImpl(name, params);
			return { text: `ok:${name}`, details: {} };
		},
		getOwnedTask: (ownerId, taskId) => {
			if (!overrides?.ownedTask) return undefined;
			if (taskId !== overrides.ownedTask.id || ownerId !== overrides.ownedTask.ownerId) return undefined;
			return overrides.ownedTask;
		},
		closeIdleSession: (task) => {
			closedTasks.push(task);
			return overrides?.closeResult ?? true;
		},
		formatMeter: (snap) => `meter:${snap.dispatchTotal}`,
		meterSnapshot: () => ({ tasks: {}, totals: { sources: [], samples: 0 }, dispatchTotal: 42, refusedTotal: {} }),
	});

	const byName = (name: string): CommandDefinition => {
		const found = defs.find((d) => d.name === name);
		if (!found) throw new Error(`command not registered: ${name}`);
		return found;
	};
	const run = async (name: string, rawInput: string, agentId = "session-1"): Promise<CommandResult> => {
		const def = byName(name);
		return def.handler({
			commandId: "cmd-1" as never,
			agent: { id: agentId, session: { header: { cwd: overrides?.cwd ?? "/work/project" } } } as never,
			rawInput,
			attachments: [],
			signal: AbortSignal.abort(),
		});
	};

	return { defs, disposer, disposedNames, calls, closedTasks, run };
}

test("registers external-agents and external-agent-stats with input hints and disposes cleanly", () => {
	const s = setup();
	assert.deepEqual(s.defs.map((d) => d.name), ["external-agents", "external-agent-stats"]);
	for (const d of s.defs) {
		assert.ok(d.description.length > 0);
		assert.ok(d.input && d.input.hint.trim().length > 0);
	}
	s.disposer();
	assert.deepEqual([...s.disposedNames].sort(), ["external-agent-stats", "external-agents"]);
});

test("list/empty/status/stop subcommands forward exact tool names and params with runCtx", async () => {
	const s = setup();
	const agentId = "sess-owner-9";

	for (const input of ["", "   ", "list"]) {
		const r = await s.run("external-agents", input, agentId);
		assert.equal(r.kind, "success");
		assert.equal(r.text, "ok:external_agent_status");
	}
	assert.deepEqual(s.calls[0].params, {});

	const status = await s.run("external-agents", "status pi-7", agentId);
	assert.equal(status.text, "ok:external_agent_status");
	assert.deepEqual(s.calls.at(-1)?.params, { taskId: "pi-7" });

	await s.run("external-agents", "stop pi-8", agentId);
	assert.equal(s.calls.at(-1)?.name, "external_agent_stop");
	assert.deepEqual(s.calls.at(-1)?.params, { taskId: "pi-8" });

	await s.run("external-agents", "stop all", agentId);
	assert.deepEqual(s.calls.at(-1)?.params, { all: true });

	const lastCtx = s.calls.at(-1)!.ctx;
	assert.equal(lastCtx.ownerId, agentId);
	assert.equal(lastCtx.cwd, "/work/project");
	assert.equal(lastCtx.sessionDir, sessionDirForOwner(agentId));
});

test("steer and follow-up forward message parameter (verified pi schema param name)", async () => {
	const s = setup();
	await s.run("external-agents", "steer pi-1 wrap it up quickly");
	assert.equal(s.calls[0].name, "external_agent_steer");
	assert.deepEqual(s.calls[0].params, { taskId: "pi-1", message: "wrap it up quickly" });

	await s.run("external-agents", "follow-up pi-1 add tests for the edge case");
	assert.equal(s.calls[1].name, "external_agent_follow_up");
	assert.deepEqual(s.calls[1].params, { taskId: "pi-1", message: "add tests for the edge case" });

	await s.run("external-agents", "followup pi-1 alias check");
	assert.equal(s.calls[2].name, "external_agent_follow_up");
	assert.deepEqual(s.calls[2].params, { taskId: "pi-1", message: "alias check" });
});

test("close only closes owned task and reports friendly errors", async () => {
	const ownedTask = { id: "pi-owned", ownerId: "session-1", state: "done", sessionAlive: true } as unknown as Task;
	const s = setup({ ownedTask, closeResult: true });

	const ok = await s.run("external-agents", "close pi-owned", "session-1");
	assert.equal(ok.kind, "success");
	assert.equal(s.closedTasks.length, 1);
	assert.equal(s.calls.length, 0, "close uses closeIdleSession, not runTool");

	const wrongOwner = await s.run("external-agents", "close pi-owned", "other-session");
	assert.equal(wrongOwner.kind, "error");
	assert.equal(s.closedTasks.length, 1, "not closed when owner differs");

	const sBusy = setup({ ownedTask, closeResult: false });
	const busyRes = await sBusy.run("external-agents", "close pi-owned", "session-1");
	assert.equal(busyRes.kind, "error");

	const sMissing = setup();
	const missingRes = await sMissing.run("external-agents", "close nope", "session-1");
	assert.equal(missingRes.kind, "error");
	assert.equal(sMissing.closedTasks.length, 0);
});

test("invalid invocations return error with usage and thrown runTool errors are caught", async () => {
	const s = setup();
	for (const input of ["status", "stop", "steer pi-1", "steer", "follow-up pi-1", "close", "bogus-subcommand"]) {
		const r = await s.run("external-agents", input);
		assert.equal(r.kind, "error", `expected error for ${input}`);
		if (r.kind === "error") assert.ok(r.text.includes("/external-agents"), r.text);
	}
	assert.equal(EXTERNAL_AGENTS_USAGE.startsWith("Usage: /external-agents"), true);

	const sThrow = setup({
		runToolImpl: () => {
			throw new Error("hub exploded");
		},
	});
	const caught = await sThrow.run("external-agents", "list");
	assert.equal(caught.kind, "error");
	if (caught.kind === "error") assert.ok(caught.text.includes("hub exploded"));
});

test("external-agent-stats formats injected meter snapshot", async () => {
	const s = setup();
	const r = await s.run("external-agent-stats", "");
	assert.deepEqual(r, { kind: "success", text: "meter:42" });
});
