/**
 * Scaffold stub — replaced by C1's full port of pi-external-agent src/hub/registry.ts.
 * All exports below are part of the cross-module contract C3 (host plugin, HTTP, commands) uses.
 */

import type { Meter, MeterSnapshot } from "../meter.ts";
import type { Task } from "./shared.ts";
import type { HubHostBridge } from "./host-types.ts";

export const meter: Meter = {
	record() {},
	recordDispatch() {},
	recordRefused() {},
	snapshot(): MeterSnapshot {
		return { tasks: {}, totals: { sources: [], samples: 0 }, dispatchTotal: 0, refusedTotal: {} };
	},
	totalsFor() {
		return undefined;
	},
};

export const taskRegistry: { tasks: Map<string, Task>; notifyFleet?: () => void } = { tasks: new Map() };
export const tasks = taskRegistry.tasks;

export const finalizeHooks: {
	sessionDir?: string;
	exec?: (
		command: string,
		args: string[],
		options: { cwd: string; timeout: number },
	) => Promise<{ stdout: string; stderr: string; code: number }>;
} = {};

export function registerOwnerBridge(ownerId: string, bridge: HubHostBridge): () => void {
	void ownerId;
	void bridge;
	return () => {};
}

export function retryPendingNotifications(ownerId?: string): void {
	void ownerId;
}

export function shutdownHub(): void {}

export function closeIdleSession(task: Task): boolean {
	void task;
	return false;
}

export function stopTask(task: Task): boolean {
	void task;
	return false;
}

export function getOwnedTask(ownerId: string, taskId: string): Task | undefined {
	void ownerId;
	void taskId;
	return undefined;
}

export function formatMeterSnapshot(snapshot: MeterSnapshot): string {
	return JSON.stringify(snapshot);
}

export function scanWatchdogs(): void {}

export function setOwnerLazyParking(ownerId: string, park: boolean): void {
	void ownerId;
	void park;
}

export function getActiveToolNamesForOwner(ownerId: string): string[] {
	void ownerId;
	return [];
}

export const stallTestApi = {};

export function notifyFleetChanged(): void {}

export async function retainedWorktreesLine(): Promise<string | undefined> {
	return undefined;
}

export function stallKind(_task: Task, _now: number): "quiet" | "struggling" | null {
	return null;
}

export function presentAnswer(_task: Task, _inlineLimit: number): { text: string; truncated: boolean } {
	return { text: "", truncated: false };
}
