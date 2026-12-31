import * as path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import * as plugin from "../src/index.ts";
import { finalizeHooks, taskRegistry } from "../src/hub/registry.ts";
import { verifyExec } from "../src/platform/verify-exec.ts";
import { toolListHooks } from "../src/platform/tool-list-hooks.ts";
import type { Task } from "../src/hub/shared.ts";

const TMP_BASE = path.join(process.cwd(), ".dev", "test-tmp");

function makeRichMockCtx(opts?: { invokeConnection?: boolean; liveAgents?: unknown[] }) {
	const sections: Array<Record<string, unknown>> = [];
	const commands: Array<{ name: string }> = [];
	const skills: Array<Record<string, unknown>> = [];
	const includes: unknown[] = [];
	const handlers = new Map<string, Array<(...args: never[]) => unknown>>();
	const effectDisposers: Array<() => unknown> = [];
	const injectCalls: unknown[] = [];
	const routes = new Map<string, ConnectionFetchRoute>();
	const warnings: string[] = [];
	const liveAgents = opts?.liveAgents ?? [];
	let includeDisposeCount = 0;

	const runEffect = (fn: () => unknown, label?: string): (() => void) => {
		const res = fn();
		if (typeof res === "function") effectDisposers.push(res as () => unknown);
		return () => {
			void label;
		};
	};

	const scope = {
		connection: {
			fetch: {
				register(route: ConnectionFetchRoute) {
					routes.set(route.path, route);
					return async () => {
						routes.delete(route.path);
					};
				},
			},
		},
		effect: runEffect,
	};

	const ctx = {
		tools: {
			register() {
				return () => {};
			},
			include(reg: unknown) {
				includes.push(reg);
				return () => {
					includeDisposeCount++;
				};
			},
		},
		systemPrompt: {
			section(s: Record<string, unknown>) {
				sections.push(s);
				return () => {};
			},
			getSectionOrder() {
				return 2800;
			},
		},
		skills: {
			register(s: Record<string, unknown>) {
				skills.push(s);
				return () => {};
			},
		},
		commands: {
			register(c: { name: string }) {
				commands.push(c);
				return () => {};
			},
		},
		agents: {
			list: () => liveAgents,
			get: (id: string) => liveAgents.find((a) => (a as { id?: unknown }).id === id),
		},
		workingDirectory: {
			get: () => process.cwd(),
		},
		on(name: string, fn: (...args: never[]) => unknown) {
			const arr = handlers.get(name) ?? [];
			arr.push(fn);
			handlers.set(name, arr);
			return () => {
				const i = arr.indexOf(fn);
				if (i >= 0) arr.splice(i, 1);
			};
		},
		effect: runEffect,
		inject(keys: string[], cb: (s: unknown) => unknown) {
			injectCalls.push(keys);
			if (opts?.invokeConnection !== false && keys.includes("connection")) cb(scope);
			return { dispose: async () => {} };
		},
		get() {
			return undefined;
		},
		logger: {
			warn(...args: unknown[]) {
				warnings.push(args.map(String).join(" "));
			},
		},
	};

	const runDisposers = () => {
		for (const d of [...effectDisposers].reverse()) {
			try {
				d();
			} catch {
				// ignore secondary cleanup errors
			}
		}
		effectDisposers.length = 0;
	};

	return {
		ctx: ctx as unknown as Context,
		sections,
		commands,
		skills,
		includes,
		handlers,
		injectCalls,
		routes,
		warnings,
		runDisposers,
		get includeDisposed() {
			return includeDisposeCount;
		},
	};
}

test("src/index.ts named exports, Config schema and lazyTools normalization", async () => {
	assert.equal(plugin.name, "dsh-external-agent");
	assert.deepEqual(plugin.inject, ["tools", "systemPrompt", "skills", "commands", "agents", "workingDirectory"]);
	assert.equal("default" in plugin, false, "no default export on host plugin");

	const schema = plugin.Config as unknown as {
		"~standard": { validate(v: unknown): Promise<{ value?: { lazyTools: { get(): boolean } } }> };
	};
	const r1 = await schema["~standard"].validate({});
	assert.equal(r1.value?.lazyTools.get(), true);
	const r2 = await schema["~standard"].validate({ lazyTools: false });
	assert.equal(r2.value?.lazyTools.get(), false);
});

test("apply mounts skill, commands, prompt guidance, lazy tools and HTTP routes and tears everything down cleanly", async () => {
	mkdirSync(TMP_BASE, { recursive: true });
	const tmp = mkdtempSync(join(TMP_BASE, "c3-index-"));
	const prevHome = process.env.DSH_HOME;
	const prevSkillPath = process.env.EXTERNAL_AGENT_SKILL_PATH;
	const prevChild = process.env.DSH_EXTERNAL_AGENT_CHILD;
	const prevForOwner = toolListHooks.forOwner;
	const prevExec = finalizeHooks.exec;
	const prevNotifyFleet = taskRegistry.notifyFleet;
	const prevExitCount = process.listenerCount("exit");

	try {
		process.env.DSH_HOME = tmp;
		delete process.env.DSH_EXTERNAL_AGENT_CHILD;
		const skillFile = join(tmp, "SKILL.md");
		writeFileSync(
			skillFile,
			"---\nname: external-agent\ndescription: External agent orchestration guide\n---\nBody of external-agent skill.\n",
			"utf8",
		);
		process.env.EXTERNAL_AGENT_SKILL_PATH = skillFile;

		const m = makeRichMockCtx({ invokeConnection: true });
		plugin.apply(m.ctx, { lazyTools: { get: () => true } });

		assert.deepEqual(m.commands.map((c) => c.name).sort(), ["external-agent-stats", "external-agents"]);
		assert.equal(m.sections.length, 1);
		assert.equal(m.sections[0].name, "tool:external-agent");
		assert.equal(m.sections[0].interpolate, false);
		assert.equal(m.skills.length, 1, "skill registered from EXTERNAL_AGENT_SKILL_PATH");
		assert.equal(m.skills[0].name, "external-agent");
		assert.equal(m.includes.length, 1, "AgentToolRegistry included into ctx.tools");
		assert.deepEqual(m.injectCalls, [["connection"]], "connection mounted via ctx.inject, not top-level inject");
		assert.equal(m.routes.size, 3, "3 fleet HTTP/SSE routes mounted via mock connection");
		assert.equal(typeof toolListHooks.forOwner, "function");
		assert.equal(typeof finalizeHooks.exec, "function");
		assert.equal(finalizeHooks.exec, verifyExec, 'apply must install bounded verifyExec');
		assert.notEqual(taskRegistry.notifyFleet, prevNotifyFleet);
		assert.equal(process.listenerCount("exit"), prevExitCount + 1, "exit guard listener added");

		// Invoke registered agent/pre-step handler and agent/created/disposed handlers.
		const preStep = m.handlers.get("agent/pre-step")?.[0] as unknown as (
			p: unknown,
			next: () => Promise<unknown>,
		) => Promise<unknown>;
		assert.ok(preStep, "agent/pre-step listener registered");
		const humanMsg = {
			id: "h1",
			role: "user",
			content: [{ type: "text", text: "hi" }],
			source: { kind: "user" },
		};
		const decision = await preStep(
			{ agent: { id: "nobody" }, signal: new AbortController().signal },
			async () => ({ kind: "enter", messages: [humanMsg] }),
		);
		assert.deepEqual(decision, { kind: "enter", messages: [humanMsg] });

		// Verify process exit listener kills live drivers/procs without touching real processes.
		let driverKilled = 0;
		let procKilled = 0;
		const fakeTaskId = `__c3_exit_test_${Date.now()}`;
		const fakeTask = {
			id: fakeTaskId,
			driver: {
				kill() {
					driverKilled++;
				},
			},
			proc: {
				kill(sig?: string) {
					if (sig === "SIGKILL") procKilled++;
				},
			},
		} as unknown as Task;
		taskRegistry.tasks.set(fakeTaskId, fakeTask);
		try {
			// Only run our newly added exit listener, never emit 'exit' on the process.
			const listeners = process.listeners("exit");
			const ourExitListener = listeners[listeners.length - 1] as () => void;
			ourExitListener();
			assert.equal(driverKilled, 1);
			assert.equal(procKilled, 1);
		} finally {
			taskRegistry.tasks.delete(fakeTaskId);
		}

		m.runDisposers();

		assert.equal(toolListHooks.forOwner, prevForOwner, "forOwner restored");
		assert.equal(finalizeHooks.exec, prevExec, "finalizeHooks.exec restored");
		assert.equal(taskRegistry.notifyFleet, prevNotifyFleet, "notifyFleet restored");
		assert.equal(process.listenerCount("exit"), prevExitCount, "exit listener removed on dispose");
		assert.equal(m.includeDisposed, 1, "include disposer called");
	} finally {
		if (prevHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = prevHome;
		if (prevSkillPath === undefined) delete process.env.EXTERNAL_AGENT_SKILL_PATH;
		else process.env.EXTERNAL_AGENT_SKILL_PATH = prevSkillPath;
		if (prevChild === undefined) delete process.env.DSH_EXTERNAL_AGENT_CHILD;
		else process.env.DSH_EXTERNAL_AGENT_CHILD = prevChild;
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("apply skips skill gracefully when SKILL.md absent and tolerates lazyTools boolean config + non-invoking inject", () => {
	mkdirSync(TMP_BASE, { recursive: true });
	const tmp = mkdtempSync(join(TMP_BASE, "c3-index-noskill-"));
	const prevHome = process.env.DSH_HOME;
	const prevSkillPath = process.env.EXTERNAL_AGENT_SKILL_PATH;
	const prevForOwner = toolListHooks.forOwner;
	try {
		process.env.DSH_HOME = tmp;
		delete process.env.EXTERNAL_AGENT_SKILL_PATH;
		const m = makeRichMockCtx({ invokeConnection: false });
		plugin.apply(m.ctx, { lazyTools: false });
		try {
			const worktreeSkillExists = existsSync(join(process.cwd(), "skills", "external-agent", "SKILL.md"));
			if (!worktreeSkillExists) {
				assert.equal(m.skills.length, 0);
				assert.ok(m.warnings.some((w) => w.includes("SKILL.md not found")));
			}
			assert.equal(m.commands.length, 2);
			assert.equal(m.sections.length, 1);
			assert.equal(m.routes.size, 0, "HTTP routes wait for connection via ctx.inject");
		} finally {
			m.runDisposers();
		}
		assert.equal(toolListHooks.forOwner, prevForOwner);
	} finally {
		if (prevHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = prevHome;
		if (prevSkillPath === undefined) delete process.env.EXTERNAL_AGENT_SKILL_PATH;
		else process.env.EXTERNAL_AGENT_SKILL_PATH = prevSkillPath;
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("apply with DSH_EXTERNAL_AGENT_CHILD=1 registers nothing, starts no timers/listeners and touches no ctx globals", () => {
	const prevChild = process.env.DSH_EXTERNAL_AGENT_CHILD;
	const prevForOwner = toolListHooks.forOwner;
	const prevExec = finalizeHooks.exec;
	const prevExitCount = process.listenerCount("exit");
	try {
		process.env.DSH_EXTERNAL_AGENT_CHILD = "1";
		const touched: string[] = [];
		const poisonCtx = new Proxy(
			{},
			{
				get(_t, prop) {
					touched.push(String(prop));
					throw new Error(`child guard touched ctx.${String(prop)}`);
				},
			},
		) as unknown as Context;

		plugin.apply(poisonCtx, { lazyTools: { get: () => true } });
		plugin.apply(poisonCtx, {});
		assert.deepEqual(touched, [], "zero ctx property accesses in child process");
		assert.equal(toolListHooks.forOwner, prevForOwner);
		assert.equal(finalizeHooks.exec, prevExec);
		assert.equal(process.listenerCount("exit"), prevExitCount, "zero exit listeners added");
	} finally {
		if (prevChild === undefined) delete process.env.DSH_EXTERNAL_AGENT_CHILD;
		else process.env.DSH_EXTERNAL_AGENT_CHILD = prevChild;
	}
});
