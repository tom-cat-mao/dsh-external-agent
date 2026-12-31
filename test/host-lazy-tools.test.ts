import test from "node:test";
import assert from "node:assert/strict";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { Context } from "@deepseek-ai/cordis";
import { ALWAYS_ON_TOOL_NAMES, EXTERNAL_AGENT_TOOL_NAMES, LAZY_TOOL_NAMES } from "../src/ui-types.ts";
import { createLazyToolController, readLazyFlag } from "../src/platform/lazy-tools.ts";
import { toolListHooks } from "../src/platform/tool-list-hooks.ts";

function makeDefinitions(): ToolDefinition[] {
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

interface FakeAgent {
	id: string;
	session: { requestHeader?: () => { tools?: Array<{ name: string }> } | undefined };
}

function makeFakeAgent(id: string, headerTools?: string[]): FakeAgent {
	return {
		id,
		session: headerTools
			? { requestHeader: () => ({ tools: headerTools.map((name) => ({ name })) }) }
			: { requestHeader: () => undefined },
	};
}

function makeFakeCtx(liveAgents: FakeAgent[] = []) {
	const listeners = new Map<string, Array<(...args: never[]) => unknown>>();
	const included: unknown[] = [];
	let includeDisposed = 0;
	const effectDisposers: Array<() => unknown> = [];
	const ctx = {
		tools: {
			include(reg: unknown) {
				included.push(reg);
				return () => {
					includeDisposed++;
				};
			},
			register() {
				return () => {};
			},
		},
		agents: {
			list: () => liveAgents,
			get: (id: string) => liveAgents.find((a) => a.id === id),
		},
		on(name: string, fn: (...args: never[]) => unknown) {
			const arr = listeners.get(name) ?? [];
			arr.push(fn);
			listeners.set(name, arr);
			return () => {
				const i = arr.indexOf(fn);
				if (i >= 0) arr.splice(i, 1);
			};
		},
		effect(fn: () => () => void) {
			const d = fn();
			effectDisposers.push(d);
			return () => d();
		},
		logger: { warn() {} },
	};
	return {
		ctx: ctx as unknown as Context,
		liveAgents,
		listeners,
		included,
		effectDisposers,
		get includeDisposed() {
			return includeDisposed;
		},
		emit(name: string, payload: unknown) {
			for (const fn of [...(listeners.get(name) ?? [])]) fn(payload as never);
		},
	};
}

/** Mimic C1's setOwnerLazyParking: removes lazy tools through toolListHooks.forOwner when park=true. */
function makeParkingSpy() {
	const calls: Array<{ ownerId: string; park: boolean }> = [];
	const fn = (ownerId: string, park: boolean): void => {
		calls.push({ ownerId, park });
		const api = toolListHooks.forOwner?.(ownerId);
		if (!api) return;
		if (park) {
			api.setActiveTools(
				api.getActiveTools().filter((n) => !(LAZY_TOOL_NAMES as readonly string[]).includes(n)),
			);
		}
	};
	return { calls, fn };
}

test("lazy controller registers 7 tools into AgentToolRegistry and hooks toolListHooks lifecycle", () => {
	const prev = toolListHooks.forOwner;
	const f = makeFakeCtx();
	const parking = makeParkingSpy();
	const controller = createLazyToolController({
		ctx: f.ctx,
		definitions: makeDefinitions(),
		isLazyEnabled: () => true,
		setOwnerLazyParking: parking.fn,
	});

	try {
		assert.notEqual(toolListHooks.forOwner, prev);
		assert.equal(f.included.length, 1);
		assert.equal(controller.registry.getAll().length, 7);

		const api = toolListHooks.forOwner!("owner-1")!;
		assert.deepEqual(api.getActiveTools(), [...ALWAYS_ON_TOOL_NAMES]);
		api.setActiveTools([...ALWAYS_ON_TOOL_NAMES, "external_agent_wait"]);
		assert.deepEqual(api.getActiveTools(), [...ALWAYS_ON_TOOL_NAMES, "external_agent_wait"]);

		const agent = makeFakeAgent("owner-1");
		f.liveAgents.push(agent);
		controller.setActiveTools("owner-1", ["external_agent_start", "external_agent_compare"]);
		assert.deepEqual(
			controller.registry.getAll(agent as never).map((t) => t.name),
			["external_agent_start", "external_agent_compare"],
		);
	} finally {
		controller.dispose();
	}

	assert.equal(toolListHooks.forOwner, prev, "previous forOwner hook restored on dispose");
	assert.equal(f.includeDisposed, 1, "ctx.tools.include disposer called on dispose");
});

test("agent/created parks lazy tools for fresh sessions and keeps header-declared lazy tools after parking", () => {
	const prev = toolListHooks.forOwner;
	const agentA = makeFakeAgent("fresh-agent");
	const agentB = makeFakeAgent("resumed-agent", [
		"external_agent_start",
		"external_agent_wait",
		"external_agent_steer",
	]);
	const f = makeFakeCtx([agentA, agentB]);
	const parking = makeParkingSpy();

	const controller = createLazyToolController({
		ctx: f.ctx,
		definitions: makeDefinitions(),
		isLazyEnabled: () => true,
		setOwnerLazyParking: parking.fn,
	});

	try {
		assert.deepEqual(controller.getActiveToolNames("fresh-agent").sort(), [...ALWAYS_ON_TOOL_NAMES].sort());
		assert.deepEqual(
			controller.registry.getAll(agentA as never).map((t) => t.name).sort(),
			[...ALWAYS_ON_TOOL_NAMES].sort(),
		);

		for (const lazyName of ["external_agent_wait", "external_agent_steer"]) {
			assert.ok(controller.getActiveToolNames("resumed-agent").includes(lazyName), `resumed keeps ${lazyName}`);
			assert.ok(controller.registry.get(lazyName, agentB as never), `registry keeps ${lazyName} on resumed agent`);
		}
		assert.ok(controller.getActiveToolNames("resumed-agent").includes("external_agent_status"));

		// New agent arriving via event after mount.
		const agentC = makeFakeAgent("late-agent", ["external_agent_compare"]);
		f.liveAgents.push(agentC);
		f.emit("agent/created", { agent: agentC, source: "resume" });
		assert.ok(controller.getActiveToolNames("late-agent").includes("external_agent_compare"));
		assert.deepEqual(
			controller.registry.getAll(agentC as never).map((t) => t.name).sort(),
			[...ALWAYS_ON_TOOL_NAMES, "external_agent_compare"].sort(),
		);
	} finally {
		controller.dispose();
	}
	assert.equal(toolListHooks.forOwner, prev);
});

test("lazyEnabled=false keeps all 7 tools active and volatile update reconciles live agents", () => {
	const live = makeFakeAgent("lazy-toggle-agent");
	const f = makeFakeCtx([live]);
	let enabled = false;
	const cell = { get: () => enabled };
	const parking = makeParkingSpy();

	const controller = createLazyToolController({
		ctx: f.ctx,
		definitions: makeDefinitions(),
		config: { lazyTools: cell },
		isLazyEnabled: () => enabled,
		setOwnerLazyParking: parking.fn,
	});

	try {
		assert.deepEqual(controller.getActiveToolNames("lazy-toggle-agent").sort(), [...EXTERNAL_AGENT_TOOL_NAMES].sort());
		assert.equal(controller.registry.getAll(live as never).length, 7);

		enabled = true;
		f.emit("loader/volatile-update", []);
		assert.deepEqual(controller.getActiveToolNames("lazy-toggle-agent").sort(), [...ALWAYS_ON_TOOL_NAMES].sort());
		assert.equal(controller.registry.getAll(live as never).length, 3);

		enabled = false;
		f.emit("loader/volatile-update", []);
		assert.equal(controller.registry.getAll(live as never).length, 7);
		assert.ok(parking.calls.some((c) => c.park === true) && parking.calls.some((c) => c.park === false));
	} finally {
		controller.dispose();
	}
});

test("empty definitions array (Phase 0 stub) mounts without throwing", () => {
	const f = makeFakeCtx();
	const prev = toolListHooks.forOwner;
	const controller = createLazyToolController({
		ctx: f.ctx,
		definitions: [],
		isLazyEnabled: () => true,
	});
	try {
		assert.equal(f.included.length, 1);
		assert.equal(toolListHooks.forOwner !== prev, true);
	} finally {
		controller.dispose();
	}
	assert.equal(toolListHooks.forOwner, prev);
});

test("readLazyFlag normalizes volatile cells, booleans and defaults", () => {
	assert.equal(readLazyFlag({ lazyTools: { get: () => true } }), true);
	assert.equal(readLazyFlag({ lazyTools: { get: () => false } }), false);
	assert.equal(readLazyFlag({ lazyTools: false }), false);
	assert.equal(readLazyFlag({ lazyTools: true }), true);
	assert.equal(readLazyFlag({}), true);
	assert.equal(readLazyFlag(undefined), true);
});
