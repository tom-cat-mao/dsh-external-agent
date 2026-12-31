import test from 'node:test';
import assert from 'node:assert/strict';
import {
	agentAccentClass,
	formatCompact,
	formatCostUsd,
	formatDuration,
	formatQuietDuration,
	shortModel,
	shortenCwd,
	stateDotKind,
} from '../src/client/format.ts';
import { en, fallbackT, NS, zh } from '../src/client/locale.ts';
import { buildCardModel, toolTitleForModel } from '../src/client/card-model.ts';
import { buildActivityItems, createFleetActivityObservable } from '../src/client/activities.ts';
import { FleetStore, type EventSourceLike } from '../src/client/store.ts';
import type { FleetSnapshotDto, FleetTaskDto } from '../src/ui-types.ts';

test('format helpers produce expected compact strings and paths', () => {
	assert.equal(formatDuration(0), '0s');
	assert.equal(formatDuration(850), '0s');
	assert.equal(formatDuration(12_000), '12s');
	assert.equal(formatDuration(65_000), '1m 05s');
	assert.equal(formatDuration(3_661_000), '1h 01m');
	assert.equal(formatDuration(-5), '0s');
	assert.equal(formatDuration(Number.NaN), '0s');

	assert.equal(formatQuietDuration(125_000), '2m');
	assert.equal(formatQuietDuration(3_600_000), '1h 0m');

	assert.equal(formatCompact(999), '999');
	assert.equal(formatCompact(1234), '1.2k');
	assert.equal(formatCompact(45_000), '45k');
	assert.equal(formatCompact(1_500_000), '1.5M');
	assert.equal(formatCompact(undefined), '0');

	assert.equal(formatCostUsd(0.012345), '$0.0123');
	assert.equal(formatCostUsd(undefined), null);

	assert.equal(shortModel('deepseek/deepseek-chat'), 'deepseek-chat');
	assert.equal(shortModel('claude-sonnet-4'), 'claude-sonnet-4');

	assert.equal(shortenCwd('/work/a/b/c'), '…/b/c');
	assert.equal(shortenCwd('/home/tomcat/projects/ea/src', '/home/tomcat'), '~/projects/ea/src');
	assert.equal(shortenCwd('/home/tomcat', '/home/tomcat'), '~');

	assert.equal(stateDotKind('running'), 'ongoing');
	assert.equal(stateDotKind('running', 'quiet'), 'warning');
	assert.equal(stateDotKind('done'), 'done');
	assert.equal(stateDotKind('failed'), 'error');
	assert.equal(stateDotKind('running', null, true), 'error');
	assert.equal(stateDotKind('idle'), 'idle');

	assert.equal(agentAccentClass('pi'), 'ea-agent-pi');
	assert.equal(agentAccentClass('Codex'), 'ea-agent-codex');
	assert.equal(agentAccentClass('codebuddy'), 'ea-agent-codebuddy');
	assert.equal(agentAccentClass('unknown-cli'), 'ea-agent-other');
});

test('locale en and zh dictionaries have identical complete keys and fallback interpolation works', () => {
	assert.equal(NS, 'external-agent');
	const enKeys = Object.keys(en).sort();
	const zhKeys = Object.keys(zh).sort();
	assert.deepEqual(zhKeys, enKeys);
	assert.ok(enKeys.length >= 60);
	for (const key of enKeys) {
		const k = key as keyof typeof en;
		assert.equal(typeof en[k], 'string');
		assert.ok(en[k].length > 0, `en[${key}] non-empty`);
		assert.equal(typeof zh[k], 'string');
		assert.ok(zh[k].length > 0, `zh[${key}] non-empty`);
	}
	assert.equal(fallbackT('tab.titleWithCount', { count: 3 }), 'External agents · 3');
	assert.equal(fallbackT('card.quiet', { time: '2m' }), 'quiet 2m');
});

test('buildCardModel defensively maps all 7 tool argument and metadata shapes', () => {
	const t = (_key: string) => _key;
	const startStart = buildCardModel(
		'external_agent_start',
		'start',
		{
			argsRaw: JSON.stringify({
				agent: 'pi',
				task: 'Refactor auth module',
				mode: 'write',
				model: 'deepseek/deepseek-chat',
				effort: 'high',
				template: 'review',
				isolate: true,
				notify: 'nextTurn',
			}),
		},
	);
	assert.equal(startStart.state, 'running');
	assert.equal(startStart.running, true);
	assert.equal(startStart.agent, 'pi');
	assert.equal(startStart.brief, 'Refactor auth module');
	assert.equal(startStart.model, 'deepseek/deepseek-chat');
	assert.equal(startStart.mode, 'write');
	assert.equal(toolTitleForModel(startStart, t), 'row.start · pi');

	const startResult = buildCardModel('external_agent_start', 'result', {
		call: { name: 'external_agent_start', argsRaw: JSON.stringify({ agent: 'pi', task: 'Refactor auth module' }) },
		content: [{ type: 'text', text: 'Dispatched pi-1' }],
		isError: false,
		meta: {
			kind: 'external-agent-start',
			task: {
				taskId: 'pi-1',
				agent: 'pi',
				state: 'running',
				dispatch: { model: { requested: 'deepseek/deepseek-chat' } },
			},
		},
	});
	assert.equal(startResult.primaryTaskId, 'pi-1');
	assert.equal(startResult.taskState, 'running');
	assert.equal(startResult.model, 'deepseek/deepseek-chat');
	assert.equal(startResult.text, 'Dispatched pi-1');

	const compare = buildCardModel('external_agent_compare', 'result', {
		call: {
			argsRaw: JSON.stringify({
				task: 'Design cache',
				agents: [{ agent: 'pi' }, { agent: 'codex' }, { agent: 'claude' }],
			}),
		},
		content: [{ type: 'text', text: 'Report' }],
		meta: {
			kind: 'external-agent-compare',
			results: [
				{ index: 0, agent: 'pi', refused: false, state: 'done', answer: 'A', taskId: 'pi-1' },
				{ index: 1, agent: 'codex', refused: true, reason: 'binary not found', state: undefined },
				{
					index: 2,
					agent: 'claude',
					refused: false,
					state: 'done',
					answer: 'B',
					dispatch: { model: { requested: 'anthropic/claude' } },
				},
			],
		},
	});
	assert.equal(compare.compareResults.length, 3);
	assert.equal(compare.compareSlotCount, 3);
	assert.equal(compare.compareResults[1]?.reason, 'binary not found');
	assert.equal(compare.compareResults[2]?.model, 'anthropic/claude');
	assert.equal(toolTitleForModel(compare, t), 'row.compare · 3 row.slots');

	const refusedSteer = buildCardModel('external_agent_steer', 'result', {
		call: { argsRaw: JSON.stringify({ taskId: 'pi-2', message: 'stop editing tests' }) },
		content: [{ type: 'text', text: 'Steer not applied: turn ended' }],
		meta: { steered: false, taskId: 'pi-2', state: 'done', reason: 'turn ended' },
	});
	assert.equal(refusedSteer.state, 'refused');
	assert.equal(refusedSteer.primaryTaskId, 'pi-2');
	assert.equal(refusedSteer.promptText, 'stop editing tests');

	const waitPrep = buildCardModel('external_agent_wait', 'preparing', {
		args: {
			text: (key: string) => (key === 'taskIds' ? undefined : undefined),
			value: (key: string) => (key === 'taskIds' ? ['pi-1', 'pi-2'] : undefined),
		},
	});
	assert.deepEqual(waitPrep.taskIds, ['pi-1', 'pi-2']);

	// Malformed block/meta/content never throw.
	for (const badBlock of [
		null,
		undefined,
		42,
		'string',
		{ meta: 'broken', content: [null, 5, { type: 'image' }], call: { argsRaw: '{invalid' } },
		{ meta: { task: 'not-object', results: 'not-array', tasks: [null, {}, { taskId: 7 }] }, argsRaw: '[]' },
	]) {
		for (const phase of ['preparing', 'start', 'result']) {
			const model = buildCardModel('external_agent_status', phase, badBlock);
			assert.ok(Array.isArray(model.taskIds));
			assert.ok(Array.isArray(model.compareResults));
			assert.equal(typeof model.text, 'string');
		}
	}
});

function sampleTask(overrides: Partial<FleetTaskDto> = {}): FleetTaskDto {
	return {
		id: 'pi-1',
		ownerId: 's-act',
		agent: 'pi',
		task: 'Investigate flaky test',
		cwd: '/tmp',
		mode: 'readonly',
		state: 'running',
		notify: 'steer',
		startedAt: 10_000,
		quietForMs: 0,
		isolated: false,
		sessionAlive: true,
		steerable: true,
		followUpable: false,
		statusLine: 'running',
		previewText: 'log',
		answerLength: 3,
		turnCount: 0,
		...overrides,
	};
}

test('session panel activity mapper and observable integrate with FleetStore cleanly', () => {
	const items = buildActivityItems(
		[
			sampleTask({ id: 't1', state: 'running' }),
			sampleTask({ id: 't2', state: 'running', stallKind: 'quiet' }),
			sampleTask({ id: 't3', state: 'done' }),
			sampleTask({ id: 't4', state: 'failed' }),
			sampleTask({ id: 't5', state: 'cancelled' }),
		],
		() => {},
		async () => true,
	);
	assert.deepEqual(
		items.map((item) => item.status),
		['running', 'attention', 'done', 'failed', 'canceled'],
	);
	assert.equal(typeof items[0]!.onStop, 'function');
	assert.equal(items[2]!.onStop, undefined);

	let opened = '';
	const runningItem = buildActivityItems(
		[sampleTask({ id: 't-open' })],
		(id) => {
			opened = id;
		},
		async () => true,
	)[0]!;
	if (runningItem.action?.kind === 'goto') runningItem.action.onClick();
	assert.equal(opened, 't-open');

	const fakeSources: Array<{ onmessage: ((e: { data: unknown }) => void) | null; closed: boolean }> = [];
	const store = new FleetStore({
		eventSourceFactory: () => {
			const rec = { onmessage: null as ((e: { data: unknown }) => void) | null, onopen: null, onerror: null, closed: false, close() { this.closed = true; } };
			fakeSources.push(rec);
			return rec;
		},
	});
	const observable = createFleetActivityObservable(store, 's-act', {
		onOpen: () => {},
		onStop: async () => true,
	});
	assert.deepEqual(observable.getSnapshot(), []);
	const emptySnap = observable.getSnapshot();
	assert.equal(observable.getSnapshot(), emptySnap, 'observable getSnapshot identity stable before changes');

	let fired = 0;
	const unsub = observable.subscribe(() => {
		fired += 1;
	});
	try {
		assert.equal(fakeSources.length, 1);
		const snap: FleetSnapshotDto = {
			revision: 1,
			sessionId: 's-act',
			serverTime: 1,
			tasks: [sampleTask({ id: 't-live' })],
			totals: { active: 1, idle: 0, ended: 0 },
		};
		fakeSources[0]!.onmessage?.({ data: JSON.stringify({ type: 'snapshot', snapshot: snap }) });
		assert.equal(fired, 1);
		const nextItems = observable.getSnapshot();
		assert.equal(nextItems.length, 1);
		assert.equal(nextItems[0]!.id, 't-live');
		assert.equal(observable.getSnapshot(), nextItems, 'identity stable after snapshot read');
	} finally {
		unsub();
	}
	assert.equal(fakeSources[0]!.closed, true);
});
