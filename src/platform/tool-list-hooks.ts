/**
 * Owner-scoped tool-list bridge between the hub registry and the host's
 * per-Agent lazy tool surface. Shared contract module: do not change signatures
 * without updating both hub registry and lazy-tools host glue.
 */

export interface OwnerToolList {
	getActiveTools(): string[];
	setActiveTools(names: string[]): void;
}

export interface ToolListHooks {
	/** Return per-owner tool list controller, or undefined to use host fallback. */
	forOwner?: (ownerId: string) => OwnerToolList | undefined;
}

export const toolListHooks: ToolListHooks = {};
