import test from "node:test";
import assert from "node:assert/strict";
import type { Context } from "@deepseek-ai/cordis";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import type { Task } from "../src/hub/shared.ts";
import { createFleetService } from "../src/platform/fleet-service.ts";
import { registerFleetHttp } from "../src/platform/http-rpc.ts";

function makeTask(id: string, ownerId: string, text: string): Task {
	return {
		id,
		ownerId,
		agent: "pi",
		task: text,
		cwd: "/work",
		mode: "readonly",
		state: "running",
		proc: null,
		transport: "persistent",
		sessionAlive: true,
		answerStartIndex: 0,
		startedAt: Date.now() - 1000,
		lastEventAt: Date.now(),
		lastMeaningfulEventAt: Date.now(),
		meaningfulIntervals: [],
		events: [],
		stderr: "",
		exitCode: null,
		notify: "steer",
		notified: false,
		dispatch: { model: { requested: "m" }, effort: { requested: "low" } },
	} as unknown as Task;
}

function setup() {
	const tasks = [
		makeTask("t-s1", "s1", "task for session 1"),
		makeTask("t-s2", "s2", "task for session 2"),
	];
	const hookTarget: { notifyFleet?: () => void } = {};
	const routes = new Map<string, ConnectionFetchRoute>();
	const scopeEffectDisposers: Array<() => unknown> = [];
	const outerEffectDisposers: Array<() => unknown> = [];
	const injectKeys: unknown[] = [];

	const makeScope = () => ({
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
		effect(fn: () => () => unknown) {
			const d = fn();
			scopeEffectDisposers.push(d);
			return d;
		},
	});

	const ctx = {
		inject(keys: string[], cb: (scope: unknown) => unknown) {
			injectKeys.push(keys);
			cb(makeScope());
			return { dispose: async () => {} };
		},
		effect(fn: () => () => unknown) {
			const d = fn();
			outerEffectDisposers.push(d);
			return d;
		},
		logger: { warn() {} },
	} as unknown as Context;

	const toolCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
	const service = createFleetService({
		getTasks: () => tasks,
		getOwnedTask: (ownerId, taskId) => tasks.find((t) => t.ownerId === ownerId && t.id === taskId),
		runTool: async (name, params) => {
			toolCalls.push({ name, params });
			if (name === "external_agent_status") {
				return { text: "page text", details: {}, page: { text: "page text", nextOffset: 5, eof: false } };
			}
			return { text: `${name} ok`, details: {} };
		},
		closeIdleSession: () => true,
		fleetHookTarget: hookTarget,
		intervalMs: 0,
	});

	const cleanupHttp = registerFleetHttp(ctx, service);

	return {
		routes,
		tasks,
		toolCalls,
		service,
		cleanupHttp,
		injectKeys,
		runAllCleanup() {
			cleanupHttp();
			for (const d of [...scopeEffectDisposers, ...outerEffectDisposers].reverse()) {
				try {
					d();
				} catch {
					// ignore
				}
			}
			service.dispose();
		},
		route(path: string): ConnectionFetchRoute {
			const r = routes.get(path);
			if (!r) throw new Error(`route not mounted: ${path}`);
			return r;
		},
	};
}

test("registerFleetHttp registers three /api routes via inject(['connection'])", () => {
	const s = setup();
	try {
		assert.deepEqual(s.injectKeys, [["connection"]]);
		assert.deepEqual([...s.routes.keys()].sort(), [
			"/api/external-agent/action",
			"/api/external-agent/events",
			"/api/external-agent/state",
		]);
		assert.deepEqual(s.route("/api/external-agent/action").methods, ["POST"]);
		assert.deepEqual(s.route("/api/external-agent/state").methods, ["GET"]);
	} finally {
		s.runAllCleanup();
	}
});

test("POST action validates json/sessionId/op and forwards domain results with no-store", async () => {
	const s = setup();
	try {
		const fetchAction = s.route("/api/external-agent/action").fetch;

		const okRes = await fetchAction(
			new Request("http://localhost/api/external-agent/action", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ sessionId: "s1", op: "steer", taskId: "t-s1", text: "steer text" }),
			}),
		);
		assert.equal(okRes.status, 200);
		assert.equal(okRes.headers.get("cache-control"), "no-store");
		const body = (await okRes.json()) as { ok: boolean };
		assert.equal(body.ok, true);
		assert.deepEqual(s.toolCalls[0], {
			name: "external_agent_steer",
			params: { taskId: "t-s1", message: "steer text" },
		});

		const badJson = await fetchAction(
			new Request("http://localhost/api/external-agent/action", { method: "POST", body: "{not-json" }),
		);
		assert.equal(badJson.status, 400);
		assert.equal(((await badJson.json()) as { ok: boolean }).ok, false);

		const badBody = await fetchAction(
			new Request("http://localhost/api/external-agent/action", { method: "POST", body: "null" }),
		);
		assert.equal(badBody.status, 400);

		const noSession = await fetchAction(
			new Request("http://localhost/api/external-agent/action", {
				method: "POST",
				body: JSON.stringify({ op: "refresh" }),
			}),
		);
		assert.equal(noSession.status, 400);
	} finally {
		s.runAllCleanup();
	}
});

test("GET state returns session-scoped snapshot and requires sessionId", async () => {
	const s = setup();
	try {
		const fetchState = s.route("/api/external-agent/state").fetch;
		const missing = await fetchState(new Request("http://localhost/api/external-agent/state"));
		assert.equal(missing.status, 400);

		const res = await fetchState(new Request("http://localhost/api/external-agent/state?sessionId=s2"));
		assert.equal(res.status, 200);
		const snap = (await res.json()) as { sessionId: string; tasks: Array<{ id: string }> };
		assert.equal(snap.sessionId, "s2");
		assert.deepEqual(snap.tasks.map((t) => t.id), ["t-s2"]);
	} finally {
		s.runAllCleanup();
	}
});

test("GET events streams initial snapshot and live update, closes cleanly on abort", async () => {
	const s = setup();
	const ac = new AbortController();
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	try {
		const fetchEvents = s.route("/api/external-agent/events").fetch;
		const res = await fetchEvents(
			new Request("http://localhost/api/external-agent/events?sessionId=s1", { signal: ac.signal }),
		);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
		assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");
		assert.ok(res.body, "SSE body present");
		reader = res.body!.getReader();

		const first = await reader.read();
		assert.equal(first.done, false);
		const firstText = new TextDecoder().decode(first.value);
		assert.ok(firstText.startsWith("data: "), `expected data frame, got ${firstText.slice(0, 60)}`);
		const firstPayload = JSON.parse(firstText.trim().slice("data: ".length)) as {
			type: string;
			snapshot: { sessionId: string; tasks: Array<{ id: string }> };
		};
		assert.equal(firstPayload.type, "snapshot");
		assert.equal(firstPayload.snapshot.sessionId, "s1");
		assert.deepEqual(firstPayload.snapshot.tasks.map((t) => t.id), ["t-s1"]);
		assert.equal(s.service.subscriberCount(), 1);

		// Trigger hub notify via fleet service emit path.
		s.service.emitAll();
		const second = await reader.read();
		assert.equal(second.done, false);
		const secondText = new TextDecoder().decode(second.value);
		assert.ok(secondText.includes('"type":"update"'), `expected update frame, got ${secondText}`);

		ac.abort();
		const afterAbort = await reader.read();
		assert.equal(afterAbort.done, true, "stream closed cleanly on abort signal");
		reader.releaseLock();
		reader = undefined;
		assert.equal(s.service.subscriberCount(), 0, "SSE unsubscribe removed session listener");
	} finally {
		ac.abort();
		if (reader) {
			try {
				await reader.cancel();
			} catch {
				// Already closed.
			}
		}
		s.runAllCleanup();
		assert.equal(s.service.subscriberCount(), 0);
	}
});

test("SSE stream cancel() unsubscribes and HTTP lifetime abort closes open streams", async () => {
	const s = setup();
	try {
		const fetchEvents = s.route("/api/external-agent/events").fetch;
		const res = await fetchEvents(new Request("http://localhost/api/external-agent/events?sessionId=s1"));
		const reader = res.body!.getReader();
		await reader.read();
		assert.equal(s.service.subscriberCount(), 1);
		await reader.cancel();
		assert.equal(s.service.subscriberCount(), 0, "cancel() unsubscribed listener");

		// Second stream stays open until registerFleetHttp cleanup aborts lifetime.
		const res2 = await fetchEvents(new Request("http://localhost/api/external-agent/events?sessionId=s1"));
		const reader2 = res2.body!.getReader();
		await reader2.read();
		assert.equal(s.service.subscriberCount(), 1);
		s.cleanupHttp();
		const afterLifetime = await reader2.read();
		assert.equal(afterLifetime.done, true, "lifetime.abort() closed SSE stream");
		reader2.releaseLock();
		assert.equal(s.service.subscriberCount(), 0);
	} finally {
		s.runAllCleanup();
	}
});
