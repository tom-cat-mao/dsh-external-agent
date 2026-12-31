import { useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import {
	DisclosureRow,
	IconAgentsOutlineRegular,
	IconLayersOutlineRegular,
	IconSendOutlineRegular,
	IconStopFillRegular,
	StateDot,
	TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives';
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client';
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-tool/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import { fallbackT, NS, type FleetKey } from './locale.ts';
import { buildCardModel, toolTitleForModel, type CardModel } from './card-model.ts';
import { agentAccentClass, firstLine, formatDuration, shortModel, stateDotKind, truncate } from './format.ts';
import { postAction } from './store.ts';
import { useFleetState } from './use-fleet.ts';

export interface ToolViewInjected {
	openFleet: (focusTaskId?: string) => void;
	stopTask: (taskId: string) => Promise<unknown>;
	localeNs: typeof NS;
	ownerSessionId?: string;
}

export type CardProps = ToolCallViewProps &
	PropsLocale<typeof NS> &
	InjectFace<ToolViewInjected> & {
		sessionId?: unknown;
		useSession?: (selector: (session: { cwd?: string }) => unknown) => unknown;
	};

type Translate = (key: FleetKey, params?: Record<string, unknown>) => string;

function visualDotState(state: string, isError: boolean): StateDotState {
	return stateDotKind(state === 'ok' || state === 'refused' ? (state === 'ok' ? 'done' : 'error') : state, null, isError);
}

function toolIcon(toolName: string): ReactNode {
	if (toolName === 'external_agent_compare') return <IconLayersOutlineRegular size={14} />;
	if (toolName === 'external_agent_steer' || toolName === 'external_agent_follow_up') {
		return <IconSendOutlineRegular size={14} />;
	}
	if (toolName === 'external_agent_stop') return <IconStopFillRegular size={12} />;
	return <IconAgentsOutlineRegular size={14} />;
}

function Pill({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
	return (
		<span className={className ? `ea-pill ${className}` : 'ea-pill'} title={title}>
			{children}
		</span>
	);
}

function stateDotPropsForCard(model: CardModel): StateDotState {
	return visualDotState(model.state, model.isError || model.refused);
}

export function ExternalToolCard(props: CardProps) {
	const toolName = typeof props.toolName === 'string' ? props.toolName : 'external_agent_status';
	const phase = typeof props.phase === 'string' ? props.phase : 'start';
	const t: Translate = (key, params) => {
		if (typeof props.t === 'function') return props.t(key, params);
		return fallbackT(key, params);
	};
	const [expanded, setExpanded] = useState(false);
	const [stopping, setStopping] = useState(false);
	const sessionCwd = typeof props.useSession === 'function' ? props.useSession((s) => s?.cwd) : undefined;
	const cwd = props.cwd ?? (typeof sessionCwd === 'string' ? sessionCwd : undefined);
	const sessionId = String(props.sessionId ?? props.ownerSessionId ?? '');
	const fleetState = useFleetState(sessionId);
	const model = buildCardModel(toolName, phase, props.block);

	const stopTargetId = model.primaryTaskId;
	const liveTask = stopTargetId
		? fleetState.snapshot?.tasks.find((task) => task.id === stopTargetId)
		: undefined;
	const isTaskRunning = liveTask
		? liveTask.state === 'running'
		: model.running || model.taskState === 'running';

	const openFleet = (taskId?: string): void => {
		try {
			if (typeof props.openFleet === 'function') props.openFleet(taskId);
		} catch {
			// Sidebar may be unavailable on non-session surfaces.
		}
	};

	const handleOpenClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		openFleet(model.primaryTaskId);
	};

	const handleStopClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		if (stopping || !stopTargetId) return;
		setStopping(true);
		const runStop: (taskId: string) => Promise<unknown> =
			typeof props.stopTask === 'function'
				? props.stopTask
				: (taskId) => postAction({ sessionId, op: 'stop', taskId });
		void Promise.resolve()
			.then(() => runStop(stopTargetId))
			.catch(() => undefined)
			.finally(() => setStopping(false));
	};

	const stopPropagation = (event: ReactMouseEvent<HTMLDivElement>) => {
		event.stopPropagation();
	};

	const stateLabel = t(model.stateTextKey);
	const summary = model.summaryText || firstLine(model.text) || stateLabel;
	const title = toolTitleForModel(model, t);
	const promptLabel = toolName === 'external_agent_steer' || toolName === 'external_agent_follow_up'
		? t('card.message')
		: t('card.prompt');
	const showReceipt =
		phase === 'result' &&
		model.text.length > 0 &&
		(toolName !== 'external_agent_compare' || model.compareResults.length === 0);

	const headerChips = (
		<span className="ea-chips" data-cwd={cwd ? '1' : undefined}>
			{model.agent ? (
				<Pill className={`ea-agent ${agentAccentClass(model.agent)}`} title={model.agent}>
					{model.agent}
				</Pill>
			) : null}
			{model.mode ? (
				<Pill className={`ea-pill-mode-${model.mode}`} title={model.mode}>
					{model.mode}
				</Pill>
			) : null}
			{model.model ? (
				<Pill title={model.model}>{shortModel(model.model)}</Pill>
			) : null}
			{model.effort ? <Pill title={model.effort}>{model.effort}</Pill> : null}
			{model.primaryTaskId && phase !== 'preparing' ? (
				<Pill className="ea-pill-mono" title={model.primaryTaskId}>
					{model.primaryTaskId}
				</Pill>
			) : null}
			<span className="ea-state-inline" data-state={model.state}>
				<StateDot state={stateDotPropsForCard(model)} size={8} />
				{model.running ? (
					<TextShimmer active>{stateLabel}</TextShimmer>
				) : (
					<span>{stateLabel}</span>
				)}
			</span>
		</span>
	);

	return (
		<div className="ea-card" data-tool={toolName} data-state={model.state} data-session={sessionId}>
			<DisclosureRow
				icon={toolIcon(toolName)}
				title={title}
				running={model.running}
				open={expanded}
				expandable
				expandOnRowClick
				previewChevron
				onToggle={() => setExpanded((value) => !value)}
				collapsedContent={
					<span className="ea-summary-line">
						{model.running ? <TextShimmer active>{summary}</TextShimmer> : <span>{truncate(summary, 96)}</span>}
					</span>
				}
				headerAccessory={headerChips}
			>
				<div className="ea-card-body" onClick={stopPropagation}>
					{phase === 'preparing' ? (
						<TextShimmer active>
							{`${t('row.preparing')}${model.brief ? ` · ${truncate(firstLine(model.brief), 100)}` : ''}`}
						</TextShimmer>
					) : null}

					{model.template || model.isolate ? (
						<div className="ea-chips">
							{model.template ? <Pill>{model.template}</Pill> : null}
							{model.isolate ? <Pill>{t('card.worktree')}</Pill> : null}
						</div>
					) : null}

					{model.promptText ? (
						<div className="ea-section">
							<div className="ea-section-label">{promptLabel}</div>
							<div className="ea-prompt-preview" title={model.promptText}>
								{model.promptText}
							</div>
						</div>
					) : null}

					{model.compareResults.length > 0 ? (
						<div className="ea-compare-grid">
							{model.compareResults.map((slot) => (
								<div
									className="ea-compare-slot"
									key={`${slot.index}-${slot.taskId ?? slot.agent}`}
									data-slot-index={slot.index}
									data-refused={slot.refused ? 'true' : undefined}
								>
									<div className="ea-compare-slot-head">
										<Pill className={`ea-agent ${agentAccentClass(slot.agent)}`}>{slot.agent}</Pill>
										<span className="ea-state-inline">
											<StateDot
												state={slot.refused ? 'warning' : stateDotKind(slot.state ?? '', null, slot.state === 'failed')}
												size={8}
											/>
											<span>{slot.state ?? (slot.refused ? t('row.refused') : '')}</span>
										</span>
									</div>
									<div className="ea-chips">
										{slot.mode ? <Pill>{slot.mode}</Pill> : null}
										{slot.model ? <Pill title={slot.model}>{shortModel(slot.model)}</Pill> : null}
										{slot.taskId ? <Pill className="ea-pill-mono">{slot.taskId}</Pill> : null}
										{slot.durationMs !== undefined ? <Pill>{formatDuration(slot.durationMs)}</Pill> : null}
									</div>
									{slot.answer ? (
										<pre className="ea-pre">{slot.answer}</pre>
									) : slot.reason ? (
										<div className="ea-notice ea-notice-error">{slot.reason}</div>
									) : null}
								</div>
							))}
						</div>
					) : null}

					{model.tasksList.length > 0 ? (
						<div className="ea-chips">
							{model.tasksList.map((item) => (
								<button
									key={item.taskId}
									type="button"
									className="ea-pill"
									title={item.brief ?? item.taskId}
									onClick={(event) => {
										event.stopPropagation();
										openFleet(item.taskId);
									}}
								>
									<StateDot state={stateDotKind(item.state ?? '')} size={8} />
									<span>{`${item.taskId}${item.agent ? ` · ${item.agent}` : ''}${item.state ? ` · ${item.state}` : ''}`}</span>
								</button>
							))}
						</div>
					) : null}

					{showReceipt ? (
						<pre className="ea-pre" data-error={model.isError || model.refused ? 'true' : undefined}>
							{model.text}
						</pre>
					) : null}

					{phase === 'result' && !showReceipt && model.compareResults.length === 0 ? (
						<div className="ea-muted">{stateLabel}</div>
					) : null}

					{model.usageLine ? <div className="ea-muted">{model.usageLine}</div> : null}

					<div className="ea-actions">
						<button type="button" className="ea-btn ea-btn-ghost" onClick={handleOpenClick}>
							{t('btn.openFleet')}
						</button>
						{stopTargetId && isTaskRunning ? (
							<button
								type="button"
								className="ea-btn ea-btn-danger"
								disabled={stopping}
								onClick={handleStopClick}
							>
								{stopping ? t('btn.stopping') : t('btn.stop')}
							</button>
						) : null}
					</div>
				</div>
			</DisclosureRow>
		</div>
	);
}
