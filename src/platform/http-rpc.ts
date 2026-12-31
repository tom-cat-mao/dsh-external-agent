import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import type { ConnectionFetchRoute, HostConnectionHandle } from "@deepseek-ai/dsh-client-connection";
import type { FleetActionRequest } from "../ui-types.ts";
import type { FleetService } from "./fleet-service.ts";

const JSON_HEADERS = { "cache-control": "no-store" } as const;

function errorJson(error: string, status: number): Response {
	return Response.json({ ok: false, error }, { status, headers: JSON_HEADERS });
}

export function registerFleetHttp(ctx: Context, service: FleetService): () => void {
	const lifetime = new AbortController();
	const enc = new TextEncoder();
	const pendingDisposers = new Set<() => unknown>();
	let cleanedUp = false;

	const runDisposer = (d: () => unknown): void => {
		if (!pendingDisposers.delete(d)) return;
		try {
			void Promise.resolve(d()).catch(() => {});
		} catch {
			// Best-effort route deregistration.
		}
	};

	const cleanup = (): void => {
		if (cleanedUp) return;
		cleanedUp = true;
		lifetime.abort();
		for (const d of [...pendingDisposers]) runDisposer(d);
	};

	const registerRoute = (scope: Context, route: ConnectionFetchRoute, label: string): void => {
		const conn = scope.connection as HostConnectionHandle | undefined;
		if (!conn || !conn.fetch || typeof conn.fetch.register !== "function") return;
		const dereg = conn.fetch.register(route);
		if (typeof dereg !== "function") return;
		pendingDisposers.add(dereg);
		if (typeof scope.effect === "function") {
			scope.effect(() => () => runDisposer(dereg), label);
		}
	};

	const mountRoutes = (scope: Context): void => {
		registerRoute(
			scope,
			{
				path: "/api/external-agent/action",
				methods: ["POST"],
				requestBody: "buffered",
				fetch: async (request) => {
					let body: unknown;
					try {
						body = await request.json();
					} catch {
						return errorJson("invalid json", 400);
					}
					if (!body || typeof body !== "object" || Array.isArray(body)) {
						return errorJson("object required", 400);
					}
					const b = body as Record<string, unknown>;
					if (typeof b.sessionId !== "string" || b.sessionId.trim() === "") {
						return errorJson("sessionId required", 400);
					}
					if (typeof b.op !== "string" || b.op === "") {
						return errorJson("op required", 400);
					}
					const result = await service.action(body as FleetActionRequest);
					return Response.json(result, { status: 200, headers: JSON_HEADERS });
				},
			},
			"ea: action route",
		);

		registerRoute(
			scope,
			{
				path: "/api/external-agent/state",
				methods: ["GET"],
				requestBody: "buffered",
				fetch: async (request) => {
					const sessionId = new URL(request.url).searchParams.get("sessionId") ?? "";
					if (sessionId === "") return errorJson("sessionId required", 400);
					return Response.json(service.snapshot(sessionId), {
						status: 200,
						headers: JSON_HEADERS,
					});
				},
			},
			"ea: state route",
		);

		registerRoute(
			scope,
			{
				path: "/api/external-agent/events",
				methods: ["GET"],
				requestBody: "buffered",
				fetch: async (request) => {
					const sessionId = new URL(request.url).searchParams.get("sessionId") ?? "";
					if (sessionId === "") return errorJson("sessionId required", 400);
					if (request.signal?.aborted || lifetime.signal.aborted) {
						return errorJson("request aborted", 499);
					}
					const signal = AbortSignal.any([request.signal, lifetime.signal]);
					let cleanupStream = (): void => {};
					const stream = new ReadableStream<Uint8Array>({
						start(controller) {
							let closed = false;
							const push = (payload: unknown): void => {
								if (closed || signal.aborted) return;
								try {
									controller.enqueue(enc.encode(`data: ${JSON.stringify(payload)}\n\n`));
								} catch {
									cleanupStream();
								}
							};
							push({ type: "snapshot", snapshot: service.snapshot(sessionId) });
							const off = service.subscribe(sessionId, (snapshot) => {
								push({ type: "update", snapshot });
							});
							const timer = setInterval(() => {
								if (closed || signal.aborted) return;
								try {
									controller.enqueue(enc.encode(": keepalive\n\n"));
								} catch {
									cleanupStream();
								}
							}, 15_000);
							timer.unref?.();

							cleanupStream = () => {
								if (closed) return;
								closed = true;
								clearInterval(timer);
								signal.removeEventListener("abort", cleanupStream);
								try {
									off();
								} catch {
									// Ignore unsubscribe errors.
								}
								try {
									controller.close();
								} catch {
									// Already closed/cancelled.
								}
							};
							signal.addEventListener("abort", cleanupStream, { once: true });
							if (signal.aborted) cleanupStream();
						},
						cancel() {
							cleanupStream();
						},
					});
					return new Response(stream, {
						status: 200,
						headers: {
							"content-type": "text/event-stream; charset=utf-8",
							"cache-control": "no-cache, no-transform",
							connection: "keep-alive",
						},
					});
				},
			},
			"ea: events route",
		);
	};

	try {
		if (typeof ctx.inject === "function") {
			ctx.inject(["connection"], (scope) => {
				mountRoutes(scope);
				return undefined;
			});
		} else if ((ctx as unknown as { connection?: HostConnectionHandle }).connection) {
			mountRoutes(ctx);
		}
	} catch (err) {
		try {
			ctx.logger?.warn?.(`dsh-external-agent: fleet HTTP mount skipped: ${String((err as Error)?.message ?? err)}`);
		} catch {
			// Logger optional on mocks.
		}
	}

	if (typeof ctx.effect === "function") {
		ctx.effect(() => () => cleanup(), "ea: http lifetime");
	}

	return cleanup;
}
