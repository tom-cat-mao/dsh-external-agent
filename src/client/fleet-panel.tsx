import { useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import {
	IconChevronDownOutlineRegular,
	IconChevronRightOutlineRegular,
	IconRefreshOutlineRegular,
	StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives';
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type { FleetActionRequest, FleetActionResponse, FleetTaskDto } from '../ui-types.ts';
import { fallbackT, NS, type FleetKey } from './locale.ts';
import {
	agentAccentClass,
	formatCompact,
	formatCostUsd,
	formatDuration,
	formatQuietDuration,
	shortModel,
	shortenCwd,
	stateDotKind,
} from './format.ts';
import type { FleetSessionState } from './store.ts';
import { fleetStore, useFleetState } from './use-fleet.ts';

export type FilterTab = 'active' | 'all' | 'ended';

export interface FleetPanelInjected {
	ownerSessionId?: string;
	postAction?: (body: FleetActionRequest) => Promise<FleetActionResponse>;
}

export type FleetPanelProps = PropsRuntime<'sidebar.right.pane.tab'> &
	PropsLocale<typeof NS> &
	InjectFace<FleetPanelInjected> & {
		sessionId?: unknown;
	};

export type FleetTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> &
	PropsLocale<typeof NS> &
	InjectFace<FleetPanelInjected> & {
		sessionId?: unknown;
	};

interface AnswerPageState {
	text: string;
	nextOffset?: number;
	eof: boolean;
}

interface CompareColumn {
	taskId: string;
	agent: string;
	state: string;
	text: string;
}

type Translate = (key: FleetKey, params?: Record<string, unknown>) => string;

function taskStateDot(task: FleetTaskDto): StateDotState {
	return stateDotKind(task.state, task.stallKind, Boolean(task.error));
}

function isEndedFilterTask(task: FleetTaskDto): boolean {
	return task.state !== 'running' && !task.sessionAlive;
}

export function FleetTabTitle(props: FleetTitleProps) {
	const sessionId = String(props.ownerSessionId ?? props.sessionId ?? '');
	const state = useFleetState(sessionId);
	const t: Translate = (key, params) =>
		typeof props.t === 'function' ? props.t(key, params) : fallbackT(key, params);
	const active = state.snapshot
		? state.snapshot.tasks.filter((task) => task.state === 'running').length
		: 0;
	return <span>{active > 0 ? t('tab.titleWithCount', { count: active }) : t('tab.title')}</span>;
}

export function FleetPanel(props: FleetPanelProps) {
	const sessionId = String(props.ownerSessionId ?? props.sessionId ?? '');
	const fleetState: FleetSessionState = useFleetState(sessionId);
	const t: Translate = (key, params) =>
		typeof props.t === 'function' ? props.t(key, params) : fallbackT(key, params);

	const [filter, setFilter] = useState<FilterTab>('active');
	const [now, setNow] = useState<number>(() => Date.now());
	const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});
	const [briefOpen, setBriefOpen] = useState<Record<string, boolean>>({});
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	const [composerModes, setComposerModes] = useState<Record<string, 'steer' | 'followUp'>>({});
	const [pending, setPending] = useState<Record<string, boolean>>({});
	const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
	const [confirmStopId, setConfirmStopId] = useState<string | null>(null);
	const [pages, setPages] = useState<Record<string, AnswerPageState>>({});
	const [compareMode, setCompareMode] = useState(false);
	const [selected, setSelected] = useState<string[]>([]);
	const [compareColumns, setCompareColumns] = useState<CompareColumn[]>([]);
	const [compareBusy, setCompareBusy] = useState(false);

	const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const pendingKeysRef = useRef<Set<string>>(new Set());
	const cardRefs = useRef<Record<string, HTMLElement | null>>({});
	const inputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

	const sendAction: (body: FleetActionRequest) => Promise<FleetActionResponse> =
		props.postAction ?? ((body) => fleetStore.postAction(body));

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);

	useEffect(() => {
		return () => {
			if (confirmTimerRef.current !== undefined) clearTimeout(confirmTimerRef.current);
		};
	}, []);

	const snapshot = fleetState.snapshot;
	const tasks: FleetTaskDto[] = snapshot && Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
	const focusTaskId = fleetState.focusTaskId;

	useEffect(() => {
		if (!focusTaskId) return;
		const target = tasks.find((task) => task.id === focusTaskId);
		if (!target) return;
		setExpandedTasks((prev) => (prev[focusTaskId] ? prev : { ...prev, [focusTaskId]: true }));
		const shownInFilter =
			filter === 'all' ||
			(filter === 'active' && target.state === 'running') ||
			(filter === 'ended' && isEndedFilterTask(target));
		if (!shownInFilter) setFilter('all');
		try {
			cardRefs.current[focusTaskId]?.scrollIntoView?.({ block: 'nearest' });
		} catch {
			// Non-DOM test environments do not implement scrollIntoView.
		}
		// Only re-run when focus target changes; filter reads current value intentionally.
	}, [focusTaskId]);

	const activeTasks = tasks.filter((task) => task.state === 'running');
	const endedTasks = tasks.filter(isEndedFilterTask);
	const visibleTasks =
		filter === 'active' ? activeTasks : filter === 'ended' ? endedTasks : tasks;

	const activeTotal = snapshot?.totals ? snapshot.totals.active : activeTasks.length;
	const idleTotal = snapshot?.totals
		? snapshot.totals.idle
		: tasks.filter((task) => task.state !== 'running' && task.sessionAlive).length;
	const endedTotal = snapshot?.totals ? snapshot.totals.ended : tasks.length - activeTotal - idleTotal;

	const setPendingKey = (key: string, value: boolean): void => {
		setPending((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
	};

	const setError = (taskId: string, message: string | undefined): void => {
		setActionErrors((prev) => {
			if (message === undefined) {
				if (!(taskId in prev)) return prev;
				const next = { ...prev };
				delete next[taskId];
				return next;
			}
			return prev[taskId] === message ? prev : { ...prev, [taskId]: message };
		});
	};

	const runAction = async (
		taskId: string,
		kind: string,
		body: FleetActionRequest,
		onSuccess?: (res: FleetActionResponse) => void,
	): Promise<void> => {
		const key = `${taskId}:${kind}`;
		if (pending[key] || pendingKeysRef.current.has(key)) return;
		pendingKeysRef.current.add(key);
		setPendingKey(key, true);
		setError(taskId, undefined);
		try {
			const res = await sendAction(body);
			onSuccess?.(res);
		} catch (error) {
			setError(taskId, error instanceof Error ? error.message : String(error));
		} finally {
			pendingKeysRef.current.delete(key);
			setPendingKey(key, false);
		}
	};

	const armConfirmTimer = (): void => {
		if (confirmTimerRef.current !== undefined) clearTimeout(confirmTimerRef.current);
		confirmTimerRef.current = setTimeout(() => {
			confirmTimerRef.current = undefined;
			setConfirmStopId(null);
		}, 3000);
	};

	const handleQuickStop = (task: FleetTaskDto, event: ReactMouseEvent<HTMLButtonElement>): void => {
		event.stopPropagation();
		if (pending[`${task.id}:stop`]) return;
		if (confirmStopId !== task.id) {
			setConfirmStopId(task.id);
			armConfirmTimer();
			return;
		}
		if (confirmTimerRef.current !== undefined) {
			clearTimeout(confirmTimerRef.current);
			confirmTimerRef.current = undefined;
		}
		setConfirmStopId(null);
		void runAction(task.id, 'stop', { sessionId, op: 'stop', taskId: task.id });
	};

	const loadPage = (task: FleetTaskDto, offset: number, append: boolean): void => {
		void runAction(task.id, 'page', { sessionId, op: 'status', taskId: task.id, offset }, (res) => {
			setPages((prev) => {
				const prevText = append ? prev[task.id]?.text ?? '' : '';
				if (res.page && typeof res.page.text === 'string') {
					return {
						...prev,
						[task.id]: {
							text: prevText + res.page!.text,
							...(typeof res.page!.nextOffset === 'number' ? { nextOffset: res.page!.nextOffset } : {}),
							eof: Boolean(res.page!.eof),
						},
					};
				}
				return {
					...prev,
					[task.id]: {
						text: typeof res.text === 'string' ? res.text : prevText,
						eof: true,
					},
				};
			});
		});
	};

	const submitComposer = (task: FleetTaskDto, mode: 'steer' | 'followUp'): void => {
		const text = (drafts[task.id] ?? '').trim();
		if (!text || pending[`${task.id}:composer`]) return;
		void runAction(
			task.id,
			'composer',
			mode === 'steer'
				? { sessionId, op: 'steer', taskId: task.id, text }
				: { sessionId, op: 'followUp', taskId: task.id, text },
			(res) => {
				if (typeof res.text === 'string' && /^\s*refused\b/i.test(res.text)) {
					setError(task.id, res.text);
					return;
				}
				setDrafts((prev) => ({ ...prev, [task.id]: '' }));
			},
		);
	};

	const toggleCompareSelect = (taskId: string): void => {
		setSelected((prev) => {
			if (prev.includes(taskId)) return prev.filter((id) => id !== taskId);
			if (prev.length >= 4) return prev;
			return [...prev, taskId];
		});
	};

	const runCompare = async (): Promise<void> => {
		if (selected.length < 2 || selected.length > 4 || compareBusy) return;
		setCompareBusy(true);
		const columns: CompareColumn[] = [];
		const settled = await Promise.allSettled(
			selected.map(async (taskId) => {
				const res = await sendAction({ sessionId, op: 'status', taskId });
				const task = tasks.find((item) => item.id === taskId);
				const text =
					res.page?.text ??
					(typeof res.text === 'string' && res.text.length > 0 ? res.text : undefined) ??
					task?.previewText ??
					'';
				return {
					taskId,
					agent: task?.agent ?? taskId,
					state: task?.state ?? '',
					text,
				} satisfies CompareColumn;
			}),
		);
		for (let index = 0; index < settled.length; index += 1) {
			const item = settled[index]!;
			const taskId = selected[index]!;
			if (item.status === 'fulfilled') columns.push(item.value);
			else {
				const task = tasks.find((tItem) => tItem.id === taskId);
				columns.push({
					taskId,
					agent: task?.agent ?? taskId,
					state: task?.state ?? '',
					text: item.reason instanceof Error ? item.reason.message : String(item.reason),
				});
			}
		}
		setCompareColumns(columns);
		setCompareBusy(false);
	};

	const stopPropagation = (event: ReactMouseEvent<HTMLElement>): void => {
		event.stopPropagation();
	};

	const renderTaskCard = (task: FleetTaskDto): ReactNode => {
		const expanded = Boolean(expandedTasks[task.id]);
		const focused = focusTaskId === task.id;
		const pct =
			typeof task.contextTokens === 'number' &&
			typeof task.contextWindow === 'number' &&
			task.contextWindow > 0
				? Math.min(100, Math.round((task.contextTokens / task.contextWindow) * 100))
				: null;
		const page = pages[task.id];
		const displayText = page ? page.text : task.previewText;
		const isPartial = task.answerLength > task.previewText.length;
		const canSteer = Boolean(task.steerable);
		const canFollow = Boolean(task.followUpable);
		const composerAvailable = canSteer || canFollow;
		const wantedMode = composerModes[task.id];
		const effectiveMode: 'steer' | 'followUp' =
			wantedMode === 'steer' && canSteer
				? 'steer'
				: wantedMode === 'followUp' && canFollow
					? 'followUp'
					: canSteer
						? 'steer'
						: 'followUp';
		const draft = drafts[task.id] ?? '';
		const stopBusy = Boolean(pending[`${task.id}:stop`]);
		const closeBusy = Boolean(pending[`${task.id}:close`]);
		const pageBusy = Boolean(pending[`${task.id}:page`]);
		const composerBusyNow = Boolean(pending[`${task.id}:composer`]);
		const errorText = actionErrors[task.id];
		const elapsedMs = Math.max(0, (task.endedAt ?? now) - task.startedAt);
		const stderrText =
			task.error && task.stderrTail && task.error !== task.stderrTail
				? `${task.error}\n${task.stderrTail}`
				: task.error ?? task.stderrTail ?? '';

		return (
			<article
				key={task.id}
				ref={(element) => {
					cardRefs.current[task.id] = element;
				}}
				className="ea-task-card"
				data-task-id={task.id}
				data-state={task.state}
				data-focused={focused ? 'true' : undefined}
				onClick={stopPropagation}
			>
				<div className="ea-task-row1">
					{compareMode ? (
						<input
							type="checkbox"
							checked={selected.includes(task.id)}
							onChange={() => toggleCompareSelect(task.id)}
							aria-label={task.id}
						/>
					) : null}
					<StateDot state={taskStateDot(task)} size={10} />
					<span className={`ea-pill ea-agent ${agentAccentClass(task.agent)}`}>{task.agent}</span>
					<span className="ea-pill ea-pill-mono" title={task.id}>
						{task.id}
					</span>
					{task.model ? (
						<span className="ea-task-model" title={task.model}>
							{shortModel(task.model)}
						</span>
					) : null}
					{task.effort ? <span className="ea-pill">{task.effort}</span> : null}
					<span className="ea-spacer" />
					{task.stallKind ? (
						<span className="ea-pill ea-pill-mode-write">
							{task.stallKind === 'quiet' ? t('stall.quiet') : t('stall.struggling')}
						</span>
					) : null}
					{task.state === 'running' && task.quietForMs > 60000 ? (
						<span className="ea-task-elapsed">
							{t('card.quiet', { time: formatQuietDuration(task.quietForMs) })}
						</span>
					) : null}
					<span className="ea-task-elapsed" data-elapsed-for={task.id}>
						{formatDuration(elapsedMs)}
					</span>
				</div>

				<div className="ea-task-row2">
					<p
						className="ea-task-brief"
						data-open={briefOpen[task.id] ? 'true' : undefined}
						title={task.task}
						onClick={() => setBriefOpen((prev) => ({ ...prev, [task.id]: !prev[task.id] }))}
					>
						{task.task}
					</p>
					<div className="ea-task-meta">
						<span className={`ea-pill ea-pill-mode-${task.mode}`}>{task.mode}</span>
						{task.template ? <span className="ea-pill">{task.template}</span> : null}
						{task.isolated ? (
							<span className="ea-pill" title={task.worktreePath ?? task.cwd}>
								{t('card.worktree')}
							</span>
						) : null}
						<span className="ea-cwd" title={task.cwd}>
							{shortenCwd(task.cwd)}
						</span>
					</div>
					{pct !== null ? (
						<div className="ea-meter-wrap">
							<div className="ea-meter">
								<div
									className="ea-meter-fill"
									data-hot={pct >= 85 ? 'true' : undefined}
									style={{ width: `${pct}%` }}
								/>
							</div>
							<span>
								{`${formatCompact(task.contextTokens)} / ${formatCompact(task.contextWindow)} (${pct}%)`}
							</span>
						</div>
					) : null}
				</div>

				<div className="ea-actions">
					<button
						type="button"
						className="ea-btn ea-btn-ghost"
						onClick={() => setExpandedTasks((prev) => ({ ...prev, [task.id]: !prev[task.id] }))}
					>
						{expanded ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
						<span>{expanded ? t('btn.hideDetails') : t('btn.details')}</span>
					</button>
					{task.state === 'running' ? (
						<button
							type="button"
							className="ea-btn ea-btn-danger"
							disabled={stopBusy}
							onClick={(event) => handleQuickStop(task, event)}
						>
							<span>{stopBusy ? t('btn.stopping') : confirmStopId === task.id ? t('btn.confirmStop') : t('btn.stop')}</span>
						</button>
					) : null}
					{task.sessionAlive && task.state !== 'running' ? (
						<button
							type="button"
							className="ea-btn ea-btn-ghost"
							disabled={closeBusy}
							onClick={() => {
								void runAction(task.id, 'close', { sessionId, op: 'close', taskId: task.id });
							}}
						>
							{t('btn.close')}
						</button>
					) : null}
					{canFollow ? (
						<button
							type="button"
							className="ea-btn ea-btn-ghost"
							onClick={() => {
								setExpandedTasks((prev) => ({ ...prev, [task.id]: true }));
								setComposerModes((prev) => ({ ...prev, [task.id]: 'followUp' }));
								try {
									inputRefs.current[task.id]?.focus();
								} catch {
									// Focus is best-effort.
								}
							}}
						>
							{t('btn.followUp')}
						</button>
					) : null}
				</div>

				{errorText && !expanded ? (
					<div className="ea-error-inline" role="alert">
						{errorText}
					</div>
				) : null}

				{expanded ? (
					<div className="ea-task-body">
						{task.statusLine ? <div className="ea-muted">{task.statusLine}</div> : null}
						{displayText ? (
							<pre className="ea-pre">{displayText}</pre>
						) : (
							<div className="ea-muted">{t('row.idle')}</div>
						)}
						{isPartial || page ? (
							<div className="ea-pager">
								{isPartial ? (
									<span className="ea-muted">{t('page.partial', { length: task.answerLength })}</span>
								) : null}
								<button
									type="button"
									className="ea-btn ea-btn-ghost"
									disabled={pageBusy}
									onClick={() => loadPage(task, 0, false)}
								>
									{pageBusy ? t('btn.loading') : t('btn.readStart')}
								</button>
								{page && page.eof !== true && typeof page.nextOffset === 'number' ? (
									<button
										type="button"
										className="ea-btn ea-btn-ghost"
										disabled={pageBusy}
										onClick={() => loadPage(task, page.nextOffset!, true)}
									>
										{pageBusy ? t('btn.loading') : t('btn.nextPage')}
									</button>
								) : null}
							</div>
						) : null}
						{task.verification ? <div className="ea-verify">{task.verification}</div> : null}
						{stderrText ? <pre className="ea-stderr">{stderrText}</pre> : null}

						<div className="ea-composer">
							{composerAvailable ? (
								<>
									<div className="ea-composer-tabs">
										<button
											type="button"
											className="ea-seg-btn"
											data-active={effectiveMode === 'steer' ? 'true' : 'false'}
											disabled={!canSteer}
											onClick={() => setComposerModes((prev) => ({ ...prev, [task.id]: 'steer' }))}
										>
											{t('btn.steer')}
										</button>
										<button
											type="button"
											className="ea-seg-btn"
											data-active={effectiveMode === 'followUp' ? 'true' : 'false'}
											disabled={!canFollow}
											onClick={() => setComposerModes((prev) => ({ ...prev, [task.id]: 'followUp' }))}
										>
											{t('btn.followUp')}
										</button>
									</div>
									<textarea
										ref={(element) => {
											inputRefs.current[task.id] = element;
										}}
										className="ea-textarea"
										value={draft}
										disabled={composerBusyNow}
										placeholder={
											effectiveMode === 'steer'
												? t('composer.steerPlaceholder')
												: t('composer.followUpPlaceholder')
										}
										onChange={(event) => {
											const value = event.target.value;
											setDrafts((prev) => ({ ...prev, [task.id]: value }));
										}}
										onKeyDown={(event) => {
											if (event.key === 'Enter' && !event.shiftKey) {
												const native = event.nativeEvent as { isComposing?: boolean } | null;
												if (native && native.isComposing) return;
												event.preventDefault();
												submitComposer(task, effectiveMode);
											}
										}}
									/>
									<div className="ea-actions">
										<button
											type="button"
											className="ea-btn ea-btn-primary"
											disabled={composerBusyNow || draft.trim().length === 0}
											onClick={() => submitComposer(task, effectiveMode)}
										>
											{composerBusyNow ? t('btn.loading') : t('btn.send')}
										</button>
									</div>
								</>
							) : (
								<div className="ea-muted">{t('composer.unavailable')}</div>
							)}
						</div>
						{errorText ? (
							<div className="ea-error-inline" role="alert">
								{errorText}
							</div>
						) : null}
					</div>
				) : null}
			</article>
		);
	};

	const tokenTotals = snapshot?.totals;
	const costLabel = tokenTotals ? formatCostUsd(tokenTotals.costUsd) : null;
	const showTokens =
		tokenTotals &&
		(tokenTotals.in !== undefined ||
			tokenTotals.out !== undefined ||
			tokenTotals.cached !== undefined ||
			costLabel !== null);

	return (
		<section className="ea-panel" data-fleet-panel="1" data-session={sessionId}>
			<div className="ea-panel-top">
				<div className="ea-summary-bar">
					<span className="ea-summary-item">
						<StateDot state="ongoing" size={8} />
						<strong>{activeTotal}</strong>
						<span>{t('panel.running')}</span>
					</span>
					<span className="ea-summary-item">
						<StateDot state="idle" size={8} />
						<strong>{idleTotal}</strong>
						<span>{t('panel.idle')}</span>
					</span>
					<span className="ea-summary-item">
						<StateDot state="done" size={8} />
						<strong>{endedTotal}</strong>
						<span>{t('panel.ended')}</span>
					</span>
					<span className="ea-spacer" />
					<span className="ea-summary-item" title={fleetState.error ?? undefined}>
						<StateDot state={fleetState.connected ? 'done' : 'warning'} size={8} />
						<span>{fleetState.connected ? t('panel.live') : t('panel.reconnecting')}</span>
					</span>
					<button
						type="button"
						className="ea-icon-btn"
						title={t('btn.refresh')}
						aria-label={t('btn.refresh')}
						onClick={() => {
							void sendAction({ sessionId, op: 'refresh' }).catch(() => undefined);
						}}
					>
						<IconRefreshOutlineRegular size={14} />
					</button>
					{showTokens ? (
						<div className="ea-summary-tokens">
							{`${t('panel.tokensIn')} ${formatCompact(tokenTotals.in)} · ${t('panel.tokensOut')} ${formatCompact(tokenTotals.out)} · ${t('panel.tokensCached')} ${formatCompact(tokenTotals.cached)}`}
							{costLabel ? ` · ${costLabel} (${t('panel.cliCost')})` : ''}
						</div>
					) : null}
				</div>

				<div className="ea-toolbar">
					<div className="ea-seg" role="tablist">
						{(['active', 'all', 'ended'] as const).map((tab) => {
							const count = tab === 'active' ? activeTasks.length : tab === 'all' ? tasks.length : endedTasks.length;
							const label =
								tab === 'active'
									? t('filter.active')
									: tab === 'all'
										? t('filter.all')
										: t('filter.ended');
							return (
								<button
									key={tab}
									type="button"
									role="tab"
									aria-selected={filter === tab}
									data-active={filter === tab ? 'true' : 'false'}
									data-filter={tab}
									className="ea-seg-btn"
									onClick={() => setFilter(tab)}
								>
									{`${label} (${count})`}
								</button>
							);
						})}
					</div>
					<div className="ea-actions">
						<button
							type="button"
							className="ea-btn ea-btn-ghost"
							data-compare-toggle="1"
							onClick={() => {
								setCompareMode((value) => !value);
								setSelected([]);
								setCompareColumns([]);
							}}
						>
							{compareMode ? t('btn.exitCompare') : t('btn.compare')}
						</button>
					</div>
				</div>

				{compareMode ? (
					<div className="ea-compare-bar">
						<div className="ea-actions">
							<span className="ea-muted">{t('compare.selected', { count: selected.length })}</span>
							<button
								type="button"
								className="ea-btn ea-btn-primary"
								disabled={selected.length < 2 || selected.length > 4 || compareBusy}
								onClick={() => {
									void runCompare();
								}}
							>
								{compareBusy ? t('compare.loading') : t('btn.compareSelected')}
							</button>
							<button
								type="button"
								className="ea-btn ea-btn-ghost"
								onClick={() => {
									setSelected([]);
									setCompareColumns([]);
								}}
							>
								{t('btn.clear')}
							</button>
						</div>
						{selected.length < 2 && compareColumns.length === 0 ? (
							<div className="ea-muted">{t('compare.hint')}</div>
						) : null}
					</div>
				) : null}

				{compareColumns.length > 0 ? (
					<div className="ea-compare-strip" data-compare-results="1">
						{compareColumns.map((column) => (
							<div className="ea-compare-slot" key={column.taskId}>
								<div className="ea-compare-slot-head">
									<strong>{column.agent}</strong>
									<span className="ea-pill ea-pill-mono">{column.taskId}</span>
								</div>
								<pre className="ea-pre">{column.text}</pre>
							</div>
						))}
					</div>
				) : null}
			</div>

			<div className="ea-panel-list">
				{visibleTasks.length > 0 ? (
					visibleTasks.map(renderTaskCard)
				) : (
					<div className="ea-empty">
						<span className="ea-empty-title">
							{filter === 'active' ? t('empty.active') : filter === 'ended' ? t('empty.ended') : t('empty.all')}
						</span>
						<span className="ea-empty-hint">{t('empty.hint')}</span>
						{filter === 'active' && tasks.length > 0 ? (
							<button type="button" className="ea-btn ea-btn-ghost" onClick={() => setFilter('all')}>
								{t('btn.showAll')}
							</button>
						) : null}
					</div>
				)}
			</div>
		</section>
	);
}

export { taskStateDot };
