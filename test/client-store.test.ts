import test from 'node:test';
import assert from 'node:assert/strict';
import {
	FleetStore,
	postAction,
	type EventSourceLike,
	type FetchLike,
} from '../src/client/store.ts';
import type { FleetSnapshotDto, FleetTaskDto } from '../src/ui-types.ts';

class FakeEventSource implements EventSourceLike {
	static instances: FakeEventSource[] = [];
	readonly url: string;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onopen: (() => void) | null = null;
	onerror: ((event?: unknown) => void) | null = null;
	closed = false;
	closeCalls = 0;

	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	close(): void {
		this.closed = true;
		this.closeCalls += 1;
	}

	emit(data: unknown): void {
		this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
	}

	reset(): void {
		FakeEventSource.instances = [];
	}
}

function makeTask(overrides: Partial<FleetTaskDto> = {}): FleetTaskDto {
	return {
		id: 'pi-1',
		ownerId: 'sess-1',
		agent: 'pi',
		task: 'Fix parser bug',
		cwd: '/tmp/project',
		mode: 'readonly',
		state: 'running',
		notify: 'steer',
		startedAt: 1_700_000_000_000,
		quietForMs: 1000,
		isolated: false,
		sessionAlive: true,
		steerable: true,
		followUpable: false,
		statusLine: 'running · pi',
		previewText: 'looking at parser.ts',
		answerLength: 18,
		turnCount: 0,
		...overrides,
	};
}

function makeSnapshot(revision: number, overrides: Partial<FleetSnapshotDto> = {}): FleetSnapshotDto {
	return {
		revision,
		sessionId: 'sess-1',
		serverTime: 1_700_000_000_000 + revision * 1000,
		tasks: [makeTask()],
		totals: { active: 1, idle: 0, ended: 0 },
		...overrides,
	};
}

test('FleetStore ref-counts EventSource per session and cleans up on last unsubscribe', () => {
	FakeEventSource.instances = [];
	const store = new FleetStore({
		eventSourceFactory: (url) => {
			const es = new FakeEventSource(url);
			return es;
		},
	});
	const a = () => {};
	const b = () => {};

	const offA = store.subscribe('sess 1/ü', a);
	const offB = store.subscribe('sess 1/ü', b);
	try {
		assert.equal(FakeEventSource.instances.length, 1, 'two subscribers share one EventSource');
		const es = FakeEventSource.instances[0]!;
		assert.equal(es.url, `api/external-agent/events?sessionId=${encodeURIComponent('sess 1/ü')}`);
		assert.equal(store.activeConnectionCount(), 1);

		offA();
		assert.equal(es.closed, false);
		assert.equal(store.activeConnectionCount(), 1);

		offB();
		assert.equal(es.closed, true, 'last unsubscribe closes EventSource');
		assert.equal(es.closeCalls, 1);
		assert.equal(store.activeConnectionCount(), 0);

		const offC = store.subscribe('sess 1/ü', a);
		try {
			assert.equal(FakeEventSource.instances.length, 2, 'resubscribe opens a fresh EventSource');
			assert.notEqual(FakeEventSource.instances[1], es);
			assert.equal(FakeEventSource.instances[1]!.closed, false);
		} finally {
			offC();
		}
		assert.equal(FakeEventSource.instances[1]!.closed, true);
	} finally {
		offA();
		offB();
	}
	assert.equal(FakeEventSource.instances.every((es) => es.closed), true);
});

test('FleetStore snapshot frames, identity preservation, invalid frames and stale ES guards', () => {
	FakeEventSource.instances = [];
	const store = new FleetStore({ eventSourceFactory: (url) => new FakeEventSource(url) });
	let notifications = 0;
	const off = store.subscribe('sess-1', () => {
		notifications += 1;
	});
	try {
		const es = FakeEventSource.instances[0]!;
		const initial = store.getSnapshot('sess-1');
		assert.equal(initial.snapshot, null);
		assert.equal(initial.connected, false);

		es.onopen?.();
		assert.equal(store.getSnapshot('sess-1').connected, true);
		assert.equal(notifications, 1);
		const openState = store.getSnapshot('sess-1');
		es.onopen?.();
		assert.equal(store.getSnapshot('sess-1'), openState, 'redundant onopen preserves state identity');
		assert.equal(notifications, 1);

		const frame1 = { type: 'snapshot', snapshot: makeSnapshot(1) };
		es.emit(JSON.stringify(frame1));
		const s1 = store.getSnapshot('sess-1');
		assert.equal(s1.snapshot?.revision, 1);
		assert.equal(s1.connected, true);
		assert.equal(notifications, 2);

		// Exact duplicate frame: identical snapshot reference and no listener notification.
		es.emit(JSON.stringify(frame1));
		assert.equal(store.getSnapshot('sess-1'), s1);
		assert.equal(store.getSnapshot('sess-1').snapshot, s1.snapshot);
		assert.equal(notifications, 2, 'duplicate revision+payload frame does not notify');

		// Same revision but changed tasks IS a real change.
		const changedSameRev = {
			...makeSnapshot(1),
			tasks: [makeTask({ state: 'done', previewText: 'fixed' })],
		};
		es.emit({ type: 'update', snapshot: changedSameRev });
		assert.notEqual(store.getSnapshot('sess-1'), s1);
		assert.equal(store.getSnapshot('sess-1').snapshot?.tasks[0]?.state, 'done');
		assert.equal(notifications, 3);

		// Invalid frames ignored without throwing or notifying.
		const prev = store.getSnapshot('sess-1');
		assert.doesNotThrow(() => {
			es.emit('{not-json');
			es.emit('null');
			es.emit({ type: 'update', snapshot: { revision: 9 } });
			es.emit({ type: 'other', snapshot: makeSnapshot(2) });
			es.emit(12345);
		});
		assert.equal(store.getSnapshot('sess-1'), prev);
		assert.equal(notifications, 3);

		// Connection error keeps last snapshot reference and sets connected false.
		es.onerror?.(new Error('network down'));
		const errState = store.getSnapshot('sess-1');
		assert.equal(errState.connected, false);
		assert.equal(errState.snapshot, prev.snapshot);
		assert.equal(notifications, 4);

		es.onopen?.();
		assert.equal(store.getSnapshot('sess-1').connected, true);
		assert.equal(store.getSnapshot('sess-1').snapshot, prev.snapshot);
		assert.equal(notifications, 5);

		// Saved stale handler from closed stream cannot overwrite fresh state.
		const staleOnMessage = es.onmessage;
		off();
		assert.equal(es.closed, true);
		const off2 = store.subscribe('sess-1', () => {});
		try {
			const es2 = FakeEventSource.instances[1]!;
			es2.emit({ type: 'snapshot', snapshot: makeSnapshot(10) });
			assert.equal(store.getSnapshot('sess-1').snapshot?.revision, 10);
			const before = store.getSnapshot('sess-1');
			staleOnMessage?.({ data: JSON.stringify({ type: 'snapshot', snapshot: makeSnapshot(3) }) });
			assert.equal(store.getSnapshot('sess-1'), before, 'stale stream callback ignored');
		} finally {
			off2();
		}
	} finally {
		off();
	}
	assert.equal(FakeEventSource.instances.every((item) => item.closed), true);
});

test('FleetStore snapshot defaults missing totals and handles focusTaskInFleet notifications', () => {
	FakeEventSource.instances = [];
	const store = new FleetStore({ eventSourceFactory: (url) => new FakeEventSource(url) });
	let calls = 0;
	const listener = () => {
		calls += 1;
	};

	store.focusTaskInFleet('sess-1', 'pi-7');
	assert.equal(store.getSnapshot('sess-1').focusTaskId, 'pi-7', 'focus before mount persists');
	const preSub = store.getSnapshot('sess-1');

	const off = store.subscribe('sess-1', listener);
	try {
		assert.equal(store.getSnapshot('sess-1'), preSub, 'subscribe keeps same state reference when focus unchanged');
		store.focusTaskInFleet('sess-1', 'pi-9');
		assert.equal(store.getSnapshot('sess-1').focusTaskId, 'pi-9');
		assert.equal(calls, 1);
		store.focusTaskInFleet('sess-1', 'pi-9');
		assert.equal(calls, 1, 'focusing same id is a no-op');
		store.focusTaskInFleet('sess-1', undefined);
		assert.equal(store.getSnapshot('sess-1').focusTaskId, undefined);
		assert.equal(calls, 2);

		const es = FakeEventSource.instances[0]!;
		const snap = makeSnapshot(1, {
			tasks: [
				makeTask({ id: 'a', state: 'running', usage: { in: 1000, out: 200, cached: 50, costUsd: 0.01 } }),
				makeTask({ id: 'b', state: 'done', sessionAlive: true }),
				makeTask({ id: 'c', state: 'failed', sessionAlive: false }),
			],
			totals: undefined as unknown as FleetSnapshotDto['totals'],
		});
		es.emit({ type: 'snapshot', snapshot: snap });
		assert.deepEqual(store.getSnapshot('sess-1').snapshot?.totals, {
			active: 1,
			idle: 1,
			ended: 1,
			in: 1000,
			out: 200,
			cached: 50,
			costUsd: 0.01,
		});
	} finally {
		off();
	}
	assert.equal(store.activeConnectionCount(), 0);
});

test('postAction posts JSON to document-relative endpoint and handles errors', async () => {
	const seen: Array<{ url: string; init: { method: string; headers: Record<string, string>; credentials: string; body: string } }> = [];
	const okFetch: FetchLike = async (url, init) => {
		seen.push({ url, init });
		return {
			ok: true,
			status: 200,
			json: async () => ({ ok: true, text: 'steered', page: { text: 'hello', eof: true, nextOffset: 5 } }),
		};
	};

	const result = await postAction({ sessionId: 's1', op: 'steer', taskId: 'pi-1', text: 'hi' }, okFetch);
	assert.equal(result.ok, true);
	assert.equal(result.text, 'steered');
	assert.equal(result.page?.nextOffset, 5);
	assert.equal(seen.length, 1);
	assert.equal(seen[0]!.url, 'api/external-agent/action');
	assert.equal(seen[0]!.init.method, 'POST');
	assert.equal(seen[0]!.init.credentials, 'same-origin');
	assert.equal(seen[0]!.init.headers['content-type'], 'application/json');
	assert.equal(seen[0]!.init.headers.accept, 'application/json');
	assert.deepEqual(JSON.parse(seen[0]!.init.body), {
		sessionId: 's1',
		op: 'steer',
		taskId: 'pi-1',
		text: 'hi',
	});

	const conflictFetch: FetchLike = async () => ({
		ok: false,
		status: 409,
		json: async () => ({ ok: false, error: 'Refused: task pi-1 is busy' }),
	});
	await assert.rejects(
		postAction({ sessionId: 's1', op: 'stop', taskId: 'pi-1' }, conflictFetch),
		(err: unknown) => err instanceof Error && err.message === 'Refused: task pi-1 is busy',
	);

	const refused200Fetch: FetchLike = async () => ({
		ok: true,
		status: 200,
		json: async () => ({ ok: false, error: 'Session is not alive' }),
	});
	await assert.rejects(postAction({ sessionId: 's1', op: 'close', taskId: 'pi-1' }, refused200Fetch), /Session is not alive/);

	const badGatewayFetch: FetchLike = async () => ({
		ok: false,
		status: 502,
		json: async () => {
			throw new SyntaxError('Unexpected token <');
		},
	});
	await assert.rejects(
		postAction({ sessionId: 's1', op: 'refresh' }, badGatewayFetch),
		(err: unknown) => err instanceof Error && err.message === 'HTTP 502',
	);

	const storeFetch: FetchLike = async () => ({
		ok: true,
		status: 200,
		json: async () => ({ ok: true, text: 'closed' }),
	});
	const store = new FleetStore({ fetchImpl: storeFetch });
	const storeResult = await store.postAction({ sessionId: 's1', op: 'close', taskId: 'pi-1' });
	assert.equal(storeResult.text, 'closed');
});
