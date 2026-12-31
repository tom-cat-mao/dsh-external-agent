import type {
	SessionPanelActivityItem,
	SessionPanelActivityItemStatus,
} from '@deepseek-ai/dsh-client-ui-session-panel/client';
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client';
import type { FleetTaskDto } from '../ui-types.ts';
import { firstLine, truncate } from './format.ts';
import type { FleetStore } from './store.ts';

export function activityStatusForTask(task: FleetTaskDto): SessionPanelActivityItemStatus {
	if (task.state === 'running' && task.stallKind) return 'attention';
	if (task.state === 'running') return 'running';
	if (task.state === 'failed' || task.state === 'error') return 'failed';
	if (task.state === 'cancelled' || task.state === 'stopped') return 'canceled';
	if (task.state === 'done') return 'done';
	return task.sessionAlive ? 'inactive' : 'done';
}

export function buildActivityItems(
	tasks: readonly FleetTaskDto[],
	onOpen: (taskId: string) => void,
	onStop: (taskId: string) => Promise<boolean>,
): SessionPanelActivityItem[] {
	return tasks.map((task) => {
		const status = activityStatusForTask(task);
		const input = task.usage?.in ?? 0;
		const output = task.usage?.out ?? 0;
		const tokens = input + output;
		let item: SessionPanelActivityItem = {
			id: task.id,
			status,
			text: `${task.agent} · ${truncate(firstLine(task.task) || task.statusLine, 80)}`,
			time: task.endedAt ?? task.startedAt,
			action: { kind: 'goto', onClick: () => onOpen(task.id) },
			details: {
				title: `${task.agent} · ${task.id}`,
				description: task.statusLine ? [task.statusLine] : undefined,
				usage: {
					...(tokens > 0 ? { tokens } : {}),
					durationMs: Math.max(0, (task.endedAt ?? Date.now()) - task.startedAt),
				},
			},
		};
		if (status === 'running' || status === 'attention') {
			item = { ...item, onStop: () => onStop(task.id) };
		}
		return item;
	});
}

export interface ActivityObservable<T> {
	getSnapshot(): T;
	subscribe(listener: () => void): () => void;
}

export function createFleetActivityObservable(
	store: FleetStore,
	sessionId: string,
	options: {
		onOpen: (taskId: string) => void;
		onStop: (taskId: string) => Promise<boolean>;
		localeRevision?: () => number;
	},
): ActivityObservable<readonly SessionPanelActivityItem[]> {
	let cachedState: ReturnType<FleetStore['getSnapshot']> | undefined;
	let cachedLocaleRevision = -1;
	let cachedItems: readonly SessionPanelActivityItem[] = [];

	return {
		getSnapshot: () => {
			const state = store.getSnapshot(sessionId);
			const localeRevision = options.localeRevision ? options.localeRevision() : 0;
			if (state !== cachedState || localeRevision !== cachedLocaleRevision) {
				cachedState = state;
				cachedLocaleRevision = localeRevision;
				cachedItems = buildActivityItems(
					state.snapshot?.tasks ?? [],
					options.onOpen,
					options.onStop,
				);
			}
			return cachedItems;
		},
		subscribe: (listener: () => void) => store.subscribe(sessionId, listener),
	};
}
