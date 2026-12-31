import type { Context, Volatile } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-llm";
import type {} from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-system-prompt";
import type {} from "@deepseek-ai/dsh-skill";
import type {} from "@deepseek-ai/dsh-commands";
import type {} from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-working-directory";
import {
	closeIdleSession,
	finalizeHooks,
	formatMeterSnapshot,
	getOwnedTask,
	meter,
	registerOwnerBridge,
	retryPendingNotifications,
	setOwnerLazyParking,
	shutdownHub,
	stallKind,
	stopTask,
	taskRegistry,
} from "./hub/registry.ts";
import { getToolSpecs } from "./hub/tools.ts";
import { createDshToolDefinitions, runHubTool } from "./platform/tool-runner.ts";
import {
	UNOWNED_OWNER_ID,
	createDshHostBridge,
	getAgentById,
	resolveSessionCwd,
	sessionDirForOwner,
	type AgentLike,
} from "./platform/host-bridge.ts";
import { createLazyToolController, readLazyFlag } from "./platform/lazy-tools.ts";
import { killActiveVerifyProcesses, verifyExec } from "./platform/verify-exec.ts";
import { registerExternalSkill } from "./platform/skills.ts";
import { registerPromptGuidance } from "./platform/prompt-guidance.ts";
import { registerExternalCommands } from "./platform/commands.ts";
import { createFleetService } from "./platform/fleet-service.ts";
import { registerFleetHttp } from "./platform/http-rpc.ts";

export const name = "dsh-external-agent";

export const inject = ["tools", "systemPrompt", "skills", "commands", "agents", "workingDirectory"];

export interface Config {
	lazyTools: boolean;
}

export interface PluginConfig {
	lazyTools: Volatile<boolean>;
}

export const Config: z<Partial<Config>, PluginConfig> = z.object({
	lazyTools: z
		.boolean()
		.default(true)
		.description(
			"Activate external_agent_wait, external_agent_compare, external_agent_steer and external_agent_follow_up per session after its first real dispatch (or when a session header already declares them). Disable to keep all seven tools active from the start.",
		)
		.volatile(),
});

export { readLazyFlag };

export function apply(
	ctx: Context,
	config?: { lazyTools?: Volatile<boolean> | boolean },
): void {
	if (process.env.DSH_EXTERNAL_AGENT_CHILD === "1") return;
	if (process.env.DSH_CHILD_DISABLE_EXTERNAL_AGENT === "1") return;

	const isLazyEnabled = (): boolean => readLazyFlag(config);
	const cleanups: Array<() => unknown> = [];
	let tornDown = false;

	const prevExec = finalizeHooks.exec;
	finalizeHooks.exec = verifyExec;

	const definitions = createDshToolDefinitions({
		resolveContext: (exec) => {
			const ownerId = exec.agent ? String(exec.agent.id) : UNOWNED_OWNER_ID;
			return {
				ownerId,
				cwd: resolveSessionCwd(ctx, exec.agent),
				sessionDir: sessionDirForOwner(ownerId),
				signal: exec.signal,
			};
		},
	});

	const lazyController = createLazyToolController({
		ctx,
		definitions,
		isLazyEnabled,
		...(config !== undefined ? { config } : {}),
		setOwnerLazyParking,
	});
	cleanups.push(() => lazyController.dispose());

	const disposeGuidance = registerPromptGuidance(
		ctx,
		() => getToolSpecs(),
		(ownerId) => lazyController.getActiveToolNames(ownerId),
	);
	cleanups.push(disposeGuidance);

	const disposeSkill = registerExternalSkill(ctx);
	cleanups.push(disposeSkill);

	const disposeCommands = registerExternalCommands({
		ctx,
		runTool: runHubTool,
		getOwnedTask,
		closeIdleSession,
		formatMeter: formatMeterSnapshot,
		meterSnapshot: () => meter.snapshot(),
		resolveCwd: (agent) => resolveSessionCwd(ctx, agent),
	});
	cleanups.push(disposeCommands);

	const hostBridge = createDshHostBridge({
		getAgent: (ownerId) => getAgentById(ctx, ownerId),
	});

	const disposePreStep = ctx.on(
		"agent/pre-step",
		(payload, next) => hostBridge.handlePreStep(payload, next),
		{ prepend: true },
	);
	cleanups.push(disposePreStep);
	cleanups.push(() => hostBridge.clearNextTurn());

	const bridgeDisposers = new Map<string, () => void>();
	const attachOwnerBridge = (agent: AgentLike): void => {
		const ownerId = String(agent.id);
		const prev = bridgeDisposers.get(ownerId);
		if (prev) {
			try {
				prev();
			} catch {
				// Ignore prior bridge teardown errors.
			}
		}
		const disposeBridge = registerOwnerBridge(ownerId, hostBridge.forOwner(ownerId));
		bridgeDisposers.set(ownerId, disposeBridge);
		try {
			retryPendingNotifications(ownerId);
		} catch {
			// Notification retry is best-effort on mount.
		}
	};

	const disposeCreatedListener = ctx.on("agent/created", ({ agent }) => {
		attachOwnerBridge(agent as unknown as AgentLike);
		return undefined;
	});
	cleanups.push(disposeCreatedListener);

	const disposeDisposedListener = ctx.on("agent/disposed", ({ agent }) => {
		const ownerId = String(agent.id);
		const d = bridgeDisposers.get(ownerId);
		if (d) {
			bridgeDisposers.delete(ownerId);
			try {
				d();
			} catch {
				// Unregister best-effort.
			}
		}
	});
	cleanups.push(disposeDisposedListener);

	try {
		for (const agent of ctx.agents.list()) {
			attachOwnerBridge(agent as unknown as AgentLike);
		}
	} catch {
		// Agents list unavailable on minimal hosts.
	}
	cleanups.push(() => {
		for (const d of bridgeDisposers.values()) {
			try {
				d();
			} catch {
				// Ignore unregister errors during teardown.
			}
		}
		bridgeDisposers.clear();
	});

	const fleetService = createFleetService({
		ctx,
		getTasks: () => taskRegistry.tasks,
		getOwnedTask,
		runTool: runHubTool,
		closeIdleSession,
		stopTask,
		stallKindOf: (task, now) => stallKind(task, now),
		meterTotalsFor: (taskId) => meter.totalsFor(taskId),
		resolveCwd: (sessionId) => {
			const agent = getAgentById(ctx, sessionId);
			return agent ? resolveSessionCwd(ctx, agent) : process.cwd();
		},
	});
	cleanups.push(() => fleetService.dispose());

	const disposeHttp = registerFleetHttp(ctx, fleetService);
	cleanups.push(disposeHttp);

	const onExit = (): void => {
		killActiveVerifyProcesses();
		const killPidGroup = (pid: number | undefined): void => {
			if (typeof pid !== "number" || pid <= 0) return;
			if (process.platform !== "win32") {
				try {
					process.kill(-pid, "SIGKILL");
					return;
				} catch {
					// Fall back to killing just the child pid.
				}
			}
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// Already gone.
			}
		};
		for (const task of taskRegistry.tasks.values()) {
			try {
				const driverPid = (task.driver as unknown as { proc?: { pid?: number } | null } | undefined)?.proc?.pid;
				killPidGroup(driverPid);
				task.driver?.kill?.();
			} catch {
				// Best-effort driver kill on process exit.
			}
			try {
				killPidGroup(task.proc?.pid);
				task.proc?.kill?.("SIGKILL");
			} catch {
				// Best-effort child kill on process exit.
			}
		}
	};
	process.on("exit", onExit);
	cleanups.push(() => process.off("exit", onExit));

	ctx.effect(() => {
		return () => {
			if (tornDown) return;
			tornDown = true;
			try {
				shutdownHub();
			} catch {
				// Hub teardown must not throw out of effect disposal.
			}
			for (const fn of [...cleanups].reverse()) {
				try {
					fn();
				} catch {
					// Continue tearing down remaining resources.
				}
			}
			cleanups.length = 0;
			if (finalizeHooks.exec === verifyExec) {
				finalizeHooks.exec = prevExec;
			}
		};
	}, "dsh-external-agent: teardown");
}
