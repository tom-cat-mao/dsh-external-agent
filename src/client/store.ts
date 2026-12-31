import type { FleetActionRequest, FleetActionResponse, FleetSnapshotDto, FleetTotalsDto } from '../ui-types.ts';

export interface FleetSessionState {
	readonly snapshot: FleetSnapshotDto | null;
	readonly connected: boolean;
	readonly error: string | null;
	readonly focusTaskId?: string;
	readonly revision: number;
}

export interface EventSourceLike {
	onmessage: ((event: { data: unknown }) => void) | null;
	onopen: (() => void) | null;
	onerror: ((event?: unknown) => void) | null;
	close(): void;
}

export interface FetchResponseLike {
	readonly ok: boolean;
	readonly status: number;
	json(): Promise<unknown>;
	text?(): Promise<string>;
}

export type FetchLike = (
	url: string,
	init: {
		method: string;
		headers: Record<string, string>;
		credentials: 'same-origin';
		body: string;
	},
) => Promise<FetchResponseLike>;

export type EventSourceFactory = (url: string) => EventSourceLike;

export interface FleetStoreOptions {
	eventSourceFactory?: EventSourceFactory;
	fetchImpl?: FetchLike;
}

interface SessionRecord {
	state: FleetSessionState;
	listeners: Set<() => void>;
	es: EventSourceLike | null;
}

const ACTION_URL = 'api/external-agent/action';
const EVENTS_URL = 'api/external-agent/events';

function defaultEventSourceFactory(url: string): EventSourceLike {
	const Ctor = (globalThis as { EventSource?: new (url: string) => EventSourceLike }).EventSource;
	if (!Ctor) throw new Error('EventSource is not available in this environment.');
	return new Ctor(url);
}

const defaultFetch: FetchLike = async (url, init) => {
	const response = await globalThis.fetch(url, {
		method: init.method,
		headers: init.headers,
		credentials: init.credentials,
		body: init.body,
	});
	return {
		ok: response.ok,
		status: response.status,
		json: () => response.json() as Promise<unknown>,
		text: () => response.text(),
	};
};

export async function postAction(
	body: FleetActionRequest | Record<string, unknown>,
	fetchImpl?: FetchLike,
): Promise<FleetActionResponse> {
	const doFetch = fetchImpl ?? defaultFetch;
	const res = await doFetch(ACTION_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json' },
		credentials: 'same-origin',
		body: JSON.stringify(body),
	});
	let data: FleetActionResponse | null = null;
	try {
		const parsed: unknown = await res.json();
		if (parsed !== null && typeof parsed === 'object') data = parsed as FleetActionResponse;
	} catch {
		data = null;
	}
	if (!res.ok || data?.ok !== true) {
		const message =
			data && typeof data.error === 'string' && data.error.trim() !== '' ? data.error : `HTTP ${res.status}`;
		throw new Error(message);
	}
	return data;
}

function isFleetSnapshot(value: unknown): value is FleetSnapshotDto {
	return value !== null && typeof value === 'object' && Array.isArray((value as { tasks?: unknown }).tasks);
}

function deriveTotals(tasks: FleetSnapshotDto['tasks']): FleetTotalsDto {
	let active = 0;
	let idle = 0;
	let ended = 0;
	let inTokens = 0;
	let outTokens = 0;
	let cachedTokens = 0;
	let costUsd = 0;
	let hasCost = false;
	for (const task of tasks) {
		if (task.state === 'running') active += 1;
		else if (task.sessionAlive) idle += 1;
		else ended += 1;
		const usage = task.usage;
		if (usage) {
			if (typeof usage.in === 'number') inTokens += usage.in;
			if (typeof usage.out === 'number') outTokens += usage.out;
			if (typeof usage.cached === 'number') cachedTokens += usage.cached;
			if (typeof usage.costUsd === 'number') {
				costUsd += usage.costUsd;
				hasCost = true;
			}
		}
	}
	const totals: FleetTotalsDto = { active, idle, ended };
	if (inTokens > 0) totals.in = inTokens;
	if (outTokens > 0) totals.out = outTokens;
	if (cachedTokens > 0) totals.cached = cachedTokens;
	if (hasCost) totals.costUsd = costUsd;
	return totals;
}

/**
 * Pure TypeScript per-Session fleet store (no React or DOM imports).
 *
 * Identity rule:
 * - getSnapshot(sessionId) returns one immutable FleetSessionState reference until an
 *   actual state change replaces it (useSyncExternalStore safe).
 * - A snapshot/update frame whose `revision` equals the current snapshot revision AND
 *   whose JSON payload is identical is treated as a duplicate: the existing state and
 *   snapshot references are preserved and listeners are not notified (unless the
 *   connection flag needs to flip back to connected).
 */
export class FleetStore {
	private readonly sessions = new Map<string, SessionRecord>();
	private readonly eventSourceFactory: EventSourceFactory;
	private readonly fetchImpl: FetchLike | undefined;

	constructor(options: FleetStoreOptions = {}) {
		this.eventSourceFactory = options.eventSourceFactory ?? defaultEventSourceFactory;
		this.fetchImpl = options.fetchImpl;
	}

	getSnapshot(sessionId: string): FleetSessionState {
		const key = String(sessionId);
		let record = this.sessions.get(key);
		if (!record) {
			record = {
				state: { snapshot: null, connected: false, error: null, focusTaskId: undefined, revision: 0 },
				listeners: new Set(),
				es: null,
			};
			this.sessions.set(key, record);
		}
		return record.state;
	}

	subscribe(sessionId: string, listener: () => void): () => void {
		const key = String(sessionId);
		this.getSnapshot(key);
		const record = this.sessions.get(key)!;
		record.listeners.add(listener);

		if (!record.es) {
			let source: EventSourceLike;
			try {
				source = this.eventSourceFactory(
					`${EVENTS_URL}?sessionId=${encodeURIComponent(key)}`,
				);
			} catch (error) {
				this.replaceState(record, {
					...record.state,
					connected: false,
					error: error instanceof Error ? error.message : String(error),
				});
				notify(record);
				return () => {
					record.listeners.delete(listener);
				};
			}
			record.es = source;

			const isCurrent = (): boolean => record.es === source;
			source.onopen = () => {
				if (!isCurrent()) return;
				if (!record.state.connected || record.state.error !== null) {
					this.replaceState(record, { ...record.state, connected: true, error: null });
					notify(record);
				}
			};
			source.onerror = () => {
				if (!isCurrent()) return;
				if (record.state.connected) {
					this.replaceState(record, { ...record.state, connected: false });
					notify(record);
				}
			};
			source.onmessage = (event: { data: unknown }) => {
				if (!isCurrent()) return;
				this.handleFrame(record, event.data);
			};
		}

		let active = true;
		return () => {
			if (!active) return;
			active = false;
			record.listeners.delete(listener);
			if (record.listeners.size === 0 && record.es) {
				const source = record.es;
				record.es = null;
				source.onmessage = null;
				source.onopen = null;
				source.onerror = null;
				try {
					source.close();
				} catch {
					// Already closed.
				}
				if (this.sessions.get(key) === record && record.listeners.size === 0) {
					this.sessions.delete(key);
				}
			}
		};
	}

	activeConnectionCount(): number {
		let count = 0;
		for (const record of this.sessions.values()) if (record.es) count += 1;
		return count;
	}

	focusTaskInFleet(sessionId: string, taskId?: string): void {
		const key = String(sessionId);
		const existing = this.sessions.get(key);
		if (existing) {
			if (existing.state.focusTaskId !== taskId) {
				this.replaceState(existing, { ...existing.state, focusTaskId: taskId });
				notify(existing);
			}
			return;
		}
		this.sessions.set(key, {
			state: { snapshot: null, connected: false, error: null, focusTaskId: taskId, revision: 0 },
			listeners: new Set(),
			es: null,
		});
	}

	clearFocus(sessionId: string): void {
		this.focusTaskInFleet(sessionId, undefined);
	}

	postAction(body: FleetActionRequest | Record<string, unknown>): Promise<FleetActionResponse> {
		return postAction(body, this.fetchImpl);
	}

	private handleFrame(record: SessionRecord, rawData: unknown): void {
		let parsed: unknown;
		try {
			parsed = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
		} catch {
			return;
		}
		if (parsed === null || typeof parsed !== 'object') return;
		const frame = parsed as { type?: unknown; snapshot?: unknown };
		if (frame.type !== 'snapshot' && frame.type !== 'update') return;
		if (!isFleetSnapshot(frame.snapshot)) return;

		const raw = frame.snapshot;
		const snapshot: FleetSnapshotDto = {
			...raw,
			revision: typeof raw.revision === 'number' ? raw.revision : 0,
			sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : '',
			serverTime: typeof raw.serverTime === 'number' ? raw.serverTime : Date.now(),
			tasks: raw.tasks,
			totals: raw.totals && typeof raw.totals === 'object' ? raw.totals : deriveTotals(raw.tasks),
		};
		const prev = record.state.snapshot;
		const duplicate =
			prev !== null &&
			prev.revision === snapshot.revision &&
			JSON.stringify(prev) === JSON.stringify(snapshot);

		if (duplicate) {
			if (!record.state.connected || record.state.error !== null) {
				this.replaceState(record, { ...record.state, connected: true, error: null });
				notify(record);
			}
			return;
		}

		this.replaceState(record, {
			...record.state,
			snapshot,
			connected: true,
			error: null,
		});
		notify(record);
	}

	private replaceState(record: SessionRecord, next: FleetSessionState): void {
		record.state = next;
	}
}

function notify(record: SessionRecord): void {
	for (const listener of [...record.listeners]) {
		try {
			listener();
		} catch {
			// One listener failure must not starve other subscribers.
		}
	}
}
