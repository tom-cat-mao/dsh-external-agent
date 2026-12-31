import { createElement } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import {
	IconAgentsOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-ui-slots/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-tool/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type {} from '@deepseek-ai/dsh-client-commands/client';
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client';
import { EXTERNAL_AGENT_TOOL_NAMES, type FleetActionRequest } from '../ui-types.ts';
import { fallbackT, NS, registerLocale, type FleetKey } from './locale.ts';
import { ExternalToolCard, type ToolViewInjected } from './tool-cards.tsx';
import { FleetPanel, FleetTabTitle, type FleetPanelInjected } from './fleet-panel.tsx';
import { createFleetActivityObservable } from './activities.ts';
import { injectStyles } from './styles.ts';
import { postAction } from './store.ts';
import { fleetStore } from './use-fleet.ts';

export const name = 'dsh-external-agent';
export const inject = ['slots', 'locale'];

export const TAB_ID = 'external-agents';
export const TAB_KIND = 'external-agents';

const ACTIVITY_ID = 'external-agents';

function FleetIcon(props: IconProps) {
	return createElement(IconAgentsOutlineRegular, {
		size: props.size ?? 16,
		...(props.className !== undefined ? { className: props.className } : {}),
	});
}

function ActivityIcon() {
	return createElement(IconAgentsOutlineRegular, { size: 16 });
}

export function apply(ctx: Context): void {
	let boundT: ((key: FleetKey, params?: Record<string, unknown>) => string) | undefined;
	try {
		const localeT = ctx.locale.bind(NS);
		boundT = (key, params) => localeT(key, params);
	} catch {
		boundT = undefined;
	}
	const t = (key: FleetKey, params?: Record<string, unknown>): string => {
		try {
			return boundT ? boundT(key, params) : fallbackT(key, params);
		} catch {
			return fallbackT(key, params);
		}
	};

	const openSidebarTab = (): void => {
		try {
			ctx.sidebarRight.openTab(TAB_KIND);
			return;
		} catch {
			// Fall through to ctx.get or no-op when no session surface is mounted.
		}
		try {
			const service = ctx.get('sidebarRight') as { openTab?: (kind: string) => void } | undefined;
			service?.openTab?.(TAB_KIND);
		} catch {
			// Opening the sidebar is best-effort outside session surfaces.
		}
	};

	const openFleetForSession = (sessionId?: string, focusTaskId?: string): void => {
		if (focusTaskId !== undefined && sessionId !== undefined) {
			try {
				fleetStore.focusTaskInFleet(sessionId, focusTaskId);
			} catch {
				// Focus highlight is best-effort.
			}
		}
		openSidebarTab();
	};

	try {
		ctx.effect(() => registerLocale(ctx), 'external-agent: locale');
	} catch {
		// Never block remaining registrations on locale failures.
	}

	try {
		ctx.effect(() => injectStyles(), 'external-agent: styles');
	} catch {
		// Style injection is optional in non-DOM contexts.
	}

	for (const toolName of EXTERNAL_AGENT_TOOL_NAMES) {
		try {
			ctx.slots.inject('tool.call.toolview', () =>
				ctx.slots.register(
					{
						name: 'tool.call.toolview',
						key: toolName,
						locale: NS,
						inject: (sessionId): ToolViewInjected => ({
							ownerSessionId: String(sessionId),
							localeNs: NS,
							openFleet: (focusTaskId?: string) => openFleetForSession(String(sessionId), focusTaskId),
							stopTask: (taskId: string) =>
								postAction({ sessionId: String(sessionId), op: 'stop', taskId }),
						}),
					},
					ExternalToolCard,
				),
			);
		} catch {
			// Continue registering the other tool views.
		}
	}

	try {
		ctx.slots.inject('sidebar.right.pane.tab', () =>
			ctx.slots.register(
				{
					name: 'sidebar.right.pane.tab',
					key: TAB_ID,
					locale: NS,
					inject: (sessionId): FleetPanelInjected => ({
						ownerSessionId: String(sessionId),
						postAction: (body: FleetActionRequest) =>
							fleetStore.postAction({ ...body, sessionId: String(sessionId) } as FleetActionRequest),
					}),
				},
				FleetPanel,
			),
		);
	} catch {
		// Optional sidebar slot may be absent.
	}

	try {
		ctx.slots.inject('sidebar.right.pane.tab.title', () =>
			ctx.slots.register(
				{
					name: 'sidebar.right.pane.tab.title',
					key: TAB_ID,
					locale: NS,
					inject: (sessionId): FleetPanelInjected => ({
						ownerSessionId: String(sessionId),
					}),
				},
				FleetTabTitle,
			),
		);
	} catch {
		// Live title is optional.
	}

	try {
		ctx.inject(['sidebarRightTabs'], (scope) => {
			try {
				scope.effect(
					() =>
						scope.sidebarRightTabs.register({
							id: TAB_ID,
							kind: TAB_KIND,
							title: () => t('tab.title'),
							multiple: true,
							keepMounted: true,
							guide: [
								{
									id: 'fleet',
									order: 60,
									title: () => t('guide.title'),
									description: () => t('guide.desc'),
									icon: FleetIcon,
								},
							],
						}),
					'external-agent: sidebar tab type',
				);
			} catch {
				// A conflicting tab kind must not break tool cards.
			}
		});
	} catch {
		// sidebarRightTabs service unavailable.
	}

	try {
		ctx.inject(['commandUi', 'sidebarRight'], (scope) => {
			const runOpen = (): void => {
				try {
					scope.sidebarRight.openTab(TAB_KIND);
				} catch {
					openSidebarTab();
				}
			};
			try {
				scope.effect(
					() =>
						scope.commandUi.register({
							name: 'fleet',
							label: () => t('command.fleet'),
							description: () => t('command.fleet.desc'),
							icon: FleetIcon,
							available: () => true,
							ui: { kind: 'action', run: () => runOpen() },
						}),
					'external-agent: /fleet command',
				);
			} catch {
				// Duplicate or unavailable command registry.
			}
			try {
				const disposeDecoration = scope.commandUi.decorate({
					name: 'external-agents',
					available: () => true,
					ui: { kind: 'action', run: () => runOpen() },
				});
				scope.effect(() => disposeDecoration, 'external-agent: /external-agents decoration');
			} catch {
				// Decoration is optional; bare /external-agents falls back to Host command.
			}
		});
	} catch {
		// commandUi service unavailable.
	}

	try {
		ctx.slots.inject('conversation.session.panel.activity.icon', () =>
			ctx.slots.register(
				{
					name: 'conversation.session.panel.activity.icon',
					key: ACTIVITY_ID,
				},
				ActivityIcon,
			),
		);
	} catch {
		// Session panel icon slot is optional.
	}

	try {
		ctx.inject(['sessionPanelActivities'], (scope) => {
			try {
				scope.effect(
					() =>
						scope.sessionPanelActivities.register({
							id: ACTIVITY_ID,
							order: 210,
							title: () => t('activity.title'),
							observe: (sessionId) => {
								const key = String(sessionId);
								return createFleetActivityObservable(fleetStore, key, {
									onOpen: (taskId) => openFleetForSession(key, taskId),
									onStop: async (taskId) => {
										try {
											await fleetStore.postAction({ sessionId: key, op: 'stop', taskId });
											return true;
										} catch {
											return false;
										}
									},
									localeRevision: () => {
										try {
											return ctx.locale.getSnapshot().revision;
										} catch {
											return 0;
										}
									},
								});
							},
						}),
					'external-agent: session panel activities',
				);
			} catch {
				// Activity registration is best-effort.
			}
		});
	} catch {
		// sessionPanelActivities service unavailable.
	}
}
