import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import { AgentToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
import type {} from "@deepseek-ai/dsh-agent";
import { ALWAYS_ON_TOOL_NAMES, EXTERNAL_AGENT_TOOL_NAMES, LAZY_TOOL_NAMES } from "../ui-types.ts";
import {
	markOwnerLazyActivated,
	setOwnerLazyParking as hubSetOwnerLazyParking,
} from "../hub/registry.ts";
import { toolListHooks } from "./tool-list-hooks.ts";

const ALL_SEVEN: readonly string[] = EXTERNAL_AGENT_TOOL_NAMES;
const ALL_SEVEN_SET = new Set<string>(EXTERNAL_AGENT_TOOL_NAMES);
const LAZY_SET = new Set<string>(LAZY_TOOL_NAMES);

/**
 * Normalize `config.lazyTools` from a Cordis Volatile cell (`{ get() }`), a plain
 * boolean, or an absent value (default `true`). Also accepts the cell/boolean
 * directly for convenience.
 */
export function readLazyFlag(config: unknown): boolean {
	try {
		if (typeof config === "boolean") return config;
		if (!config || typeof config !== "object") return true;
		const container = config as { lazyTools?: unknown; get?: unknown };
		const candidate = "lazyTools" in container ? container.lazyTools : config;
		if (typeof candidate === "boolean") return candidate;
		if (candidate && typeof candidate === "object" && typeof (candidate as { get?: unknown }).get === "function") {
			return Boolean((candidate as { get: () => unknown }).get());
		}
		if (typeof container.get === "function") {
			return Boolean((container as { get: () => unknown }).get());
		}
	} catch {
		return true;
	}
	return true;
}

export interface LazyToolControllerOptions {
	ctx: Context;
	definitions: readonly ToolDefinition[];
	isLazyEnabled?: () => boolean;
	config?: unknown;
	registry?: AgentToolRegistry;
	getAgent?: (ownerId: string) => unknown;
	setOwnerLazyParking?: (ownerId: string, park: boolean) => void;
	warn?: (message: string) => void;
}

export interface LazyToolController {
	registry: AgentToolRegistry;
	dispose(): void;
	getActiveToolNames(ownerId: string): string[];
	setActiveTools(ownerId: string, names: readonly string[]): void;
	seedAgent(agent: unknown): void;
	reconcile(): void;
}

function readHeaderToolNames(agent: unknown): string[] {
	try {
		const session = (agent as { session?: unknown } | null | undefined)?.session;
		if (!session || typeof session !== "object") return [];
		const reqHeader = (session as { requestHeader?: unknown }).requestHeader;
		const header =
			typeof reqHeader === "function"
				? (reqHeader as () => unknown).call(session)
				: reqHeader;
		const tools = (header as { tools?: unknown } | null | undefined)?.tools;
		if (!Array.isArray(tools)) return [];
		const names: string[] = [];
		for (const entry of tools) {
			const name = (entry as { name?: unknown } | null | undefined)?.name;
			if (typeof name === "string" && ALL_SEVEN_SET.has(name)) names.push(name);
		}
		return names;
	} catch {
		return [];
	}
}

export function createLazyToolController(options: LazyToolControllerOptions): LazyToolController {
	const { ctx, definitions } = options;
	const registry = options.registry ?? new AgentToolRegistry();
	const registeredNames = new Set<string>(definitions.map((d) => d.name));
	const activeNames = new Map<string, string[]>();
	const disposers: Array<() => unknown> = [];
	const prevForOwner = toolListHooks.forOwner;
	let disposed = false;

	const warn = (msg: string): void => {
		if (options.warn) {
			try {
				options.warn(msg);
				return;
			} catch {
				return;
			}
		}
		try {
			ctx.logger?.warn?.(msg);
		} catch {
			// Logging is best-effort.
		}
	};

	const lazyEnabled = (): boolean => {
		if (options.config !== undefined) return readLazyFlag(options.config);
		if (options.isLazyEnabled) return options.isLazyEnabled();
		return true;
	};

	const initialDefaultNames = (): string[] =>
		lazyEnabled() ? [...ALWAYS_ON_TOOL_NAMES] : [...EXTERNAL_AGENT_TOOL_NAMES];

	const getAgentForOwner = (ownerId: string): unknown => {
		if (options.getAgent) {
			try {
				return options.getAgent(ownerId);
			} catch {
				return undefined;
			}
		}
		try {
			return (ctx.agents as unknown as { get(id: string): unknown })?.get(ownerId);
		} catch {
			return undefined;
		}
	};

	const setOnAgentRegistry = (agent: unknown, names: readonly string[]): void => {
		if (!agent || typeof agent !== "object") return;
		const valid = [...new Set(names)].filter((n) => registeredNames.has(n));
		try {
			registry.set(agent as never, valid);
		} catch (err) {
			warn(`dsh-external-agent: failed to update AgentToolRegistry: ${String((err as Error)?.message ?? err)}`);
		}
	};

	const applyForOwner = (ownerId: string, names: readonly string[]): void => {
		const clean = names.filter((n) => ALL_SEVEN_SET.has(n));
		const unique = [...new Set(clean)];
		activeNames.set(ownerId, unique);
		const agent = getAgentForOwner(ownerId);
		if (agent) setOnAgentRegistry(agent, unique);
	};

	const safePark = (ownerId: string, park: boolean): void => {
		const parkFn = options.setOwnerLazyParking ?? hubSetOwnerLazyParking;
		try {
			parkFn(ownerId, park);
		} catch (err) {
			warn(`dsh-external-agent: setOwnerLazyParking failed: ${String((err as Error)?.message ?? err)}`);
		}
	};

	const seedAgent = (agent: unknown): void => {
		if (!agent || typeof agent !== "object") return;
		const rawId = (agent as { id?: unknown }).id;
		if (rawId === undefined || rawId === null) return;
		const ownerId = String(rawId);
		const lazy = lazyEnabled();

		if (!lazy) {
			const all = [...EXTERNAL_AGENT_TOOL_NAMES];
			activeNames.set(ownerId, all);
			safePark(ownerId, false);
			applyForOwner(ownerId, all);
			setOnAgentRegistry(agent, activeNames.get(ownerId) ?? all);
			return;
		}

		const headerNames = readHeaderToolNames(agent);
		const headerLazyNames = headerNames.filter((n) => LAZY_SET.has(n));
		const prior = activeNames.get(ownerId);
		const base = prior
			? [...new Set([...ALWAYS_ON_TOOL_NAMES, ...prior])]
			: [...new Set([...ALWAYS_ON_TOOL_NAMES, ...headerNames])];

		activeNames.set(ownerId, base);
		const liveTarget = getAgentForOwner(ownerId) ?? agent;
		setOnAgentRegistry(liveTarget, base);

		safePark(ownerId, true);

		if (headerLazyNames.length > 0) {
			applyForOwner(ownerId, base);
			// Keep hub lazy state in sync so volatile reconcile / parking updates do
			// not strip header-restored lazy tools and do not re-announce activation.
			markOwnerLazyActivated(ownerId);
		}
		setOnAgentRegistry(agent, activeNames.get(ownerId) ?? base);
	};

	const reconcile = (): void => {
		const lazy = lazyEnabled();
		const liveAgents = safeListAgents(ctx);
		const owners = new Set<string>([
			...activeNames.keys(),
			...liveAgents.map((a) => String((a as { id?: unknown })?.id)),
		]);
		for (const ownerId of owners) {
			safePark(ownerId, lazy);
			if (!lazy) applyForOwner(ownerId, [...EXTERNAL_AGENT_TOOL_NAMES]);
		}
	};

	const installedForOwner = (ownerId: string): { getActiveTools(): string[]; setActiveTools(names: string[]): void } => ({
		getActiveTools: () => [...(activeNames.get(ownerId) ?? initialDefaultNames())],
		setActiveTools: (names: string[]) => applyForOwner(ownerId, names),
	});
	toolListHooks.forOwner = installedForOwner;

	try {
		for (const definition of definitions) {
			const unreg = registry.register(definition);
			if (typeof unreg === "function") disposers.push(unreg);
		}
		const unInclude = ctx.tools.include(registry);
		if (typeof unInclude === "function") disposers.push(unInclude);

		const onCreated = ctx.on("agent/created", ({ agent }) => {
			seedAgent(agent);
			return undefined;
		});
		if (typeof onCreated === "function") disposers.push(onCreated);

		// `loader/volatile-update` is declared by cordis-plugin-loader, which is not
		// in this package's type graph; cast narrowly to register the emit hook.
		const onVolatile = (
			ctx.on as unknown as (name: string, listener: () => void) => (() => boolean) | void
		).call(ctx, "loader/volatile-update", () => {
			reconcile();
		});
		if (typeof onVolatile === "function") disposers.push(onVolatile);
	} catch (err) {
		dispose();
		throw err;
	}

	for (const agent of safeListAgents(ctx)) {
		seedAgent(agent);
	}

	function dispose(): void {
		if (disposed) return;
		disposed = true;
		if (toolListHooks.forOwner === installedForOwner) {
			toolListHooks.forOwner = prevForOwner;
		}
		activeNames.clear();
		for (const d of [...disposers].reverse()) {
			try {
				d();
			} catch {
				// Disposers must not block one another.
			}
		}
		disposers.length = 0;
	}

	if (typeof ctx.effect === "function") {
		ctx.effect(() => () => dispose(), "dsh-external-agent: lazy tools");
	}

	return {
		registry,
		dispose,
		getActiveToolNames: (ownerId: string) => [...(activeNames.get(ownerId) ?? initialDefaultNames())],
		setActiveTools: applyForOwner,
		seedAgent,
		reconcile,
	};
}

function safeListAgents(ctx: Context): unknown[] {
	try {
		const list = (ctx.agents as unknown as { list?: () => unknown[] } | undefined)?.list;
		if (typeof list !== "function") return [];
		const agents = (ctx.agents as unknown as { list(): unknown[] }).list();
		return Array.isArray(agents) ? agents : [];
	} catch {
		return [];
	}
}
