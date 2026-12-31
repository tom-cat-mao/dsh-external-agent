import { useSyncExternalStore } from 'react';
import { FleetStore, type FleetSessionState } from './store.ts';

export const fleetStore = new FleetStore();

const subscribeFns = new Map<string, (listener: () => void) => () => void>();
const getSnapshotFns = new Map<string, () => FleetSessionState>();

function subscribeFor(sessionId: string): (listener: () => void) => () => void {
	const key = String(sessionId);
	let fn = subscribeFns.get(key);
	if (!fn) {
		fn = (listener: () => void) => fleetStore.subscribe(key, listener);
		subscribeFns.set(key, fn);
	}
	return fn;
}

function getSnapshotFor(sessionId: string): () => FleetSessionState {
	const key = String(sessionId);
	let fn = getSnapshotFns.get(key);
	if (!fn) {
		fn = () => fleetStore.getSnapshot(key);
		getSnapshotFns.set(key, fn);
	}
	return fn;
}

export function useFleetState(sessionId: string): FleetSessionState {
	return useSyncExternalStore(subscribeFor(sessionId), getSnapshotFor(sessionId), getSnapshotFor(sessionId));
}

export function useFleet<T>(sessionId: string, selector: (state: FleetSessionState) => T): T {
	return selector(useFleetState(sessionId));
}
