import type { ExternalAgentToolName } from '../ui-types.ts';
import type { FleetKey } from './locale.ts';
import {
	asBoolean,
	asNumber,
	asRecord,
	asString,
	firstLine,
	parseJsonObject,
	truncate,
} from './format.ts';

export type CardVisualState =
	| 'preparing'
	| 'running'
	| 'done'
	| 'failed'
	| 'cancelled'
	| 'stopped'
	| 'refused'
	| 'ok'
	| 'error'
	| 'idle';

export interface CompareSlotView {
	index: number;
	agent: string;
	state?: string;
	refused: boolean;
	reason?: string;
	answer?: string;
	taskId?: string;
	model?: string;
	mode?: string;
	durationMs?: number;
}

export interface TaskListItemView {
	taskId: string;
	agent?: string;
	state?: string;
	brief?: string;
}

export interface CardModel {
	toolName: string;
	phase: 'preparing' | 'start' | 'result';
	running: boolean;
	state: CardVisualState;
	stateTextKey:
		| 'row.preparing'
		| 'row.running'
		| 'row.done'
		| 'row.failed'
		| 'row.cancelled'
		| 'row.stopped'
		| 'row.timedOut'
		| 'row.refused'
		| 'row.ok'
		| 'row.error';
	agent?: string;
	taskIds: string[];
	primaryTaskId?: string;
	brief?: string;
	promptText?: string;
	mode?: string;
	model?: string;
	effort?: string;
	template?: string;
	isolate?: boolean;
	notify?: string;
	refused: boolean;
	isError: boolean;
	steered?: boolean;
	continued?: boolean;
	stoppedList: string[];
	timedOut?: boolean;
	aborted?: boolean;
	stalled?: string | null;
	text: string;
	taskState?: string;
	usageLine?: string;
	compareResults: CompareSlotView[];
	compareSlotCount: number;
	tasksList: TaskListItemView[];
	summaryText: string;
}

function nestedString(source: Record<string, unknown>, key: string, subKey: string): string | undefined {
	return asString(asRecord(source[key])[subKey]);
}

function modelFrom(source: Record<string, unknown>): string | undefined {
	const direct = asString(source.model);
	if (direct) return direct;
	const dispatch = asRecord(source.dispatch);
	return asString(dispatch.model) ?? nestedString(dispatch, 'model', 'requested');
}

function effortFrom(source: Record<string, unknown>): string | undefined {
	return asString(source.effort) ?? nestedString(asRecord(source.dispatch), 'effort', 'requested');
}

function modeFrom(source: Record<string, unknown>): string | undefined {
	return asString(source.mode) ?? asString(asRecord(source.dispatch).requestedMode);
}

function readPartialArgs(args: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const textFn = args.text;
	const valueFn = args.value;
	if (typeof textFn === 'function') {
		for (const key of ['task', 'prompt', 'message', 'taskId', 'agent', 'model', 'mode', 'effort', 'template', 'notify']) {
			try {
				const value = (textFn as (k: string) => unknown).call(args, key);
				if (typeof value === 'string' && value !== '') out[key] = value;
			} catch {
				// Partial JSON may not expose this key yet.
			}
		}
	}
	if (typeof valueFn === 'function') {
		for (const key of ['taskIds', 'isolate', 'agents', 'all']) {
			try {
				const value = (valueFn as (k: string) => unknown).call(args, key);
				if (value !== undefined) out[key] = value;
			} catch {
				// Ignore incomplete partial values.
			}
		}
	}
	return out;
}

function resultTextOf(block: Record<string, unknown>): string {
	const parts: string[] = [];
	if (Array.isArray(block.content)) {
		for (const item of block.content) {
			const entry = asRecord(item);
			if (entry.type === 'text' && typeof entry.text === 'string') parts.push(entry.text);
			else if (typeof entry.text === 'string') parts.push(entry.text);
		}
	}
	if (parts.length === 0) {
		const error = asRecord(block.error);
		const errName = asString(error.name);
		const errCode = asString(error.code);
		if (errName || errCode) parts.push([errName, errCode].filter(Boolean).join(': '));
	}
	return parts.join('\n');
}

function formatUsage(usageUnknown: unknown): string | undefined {
	const usage = asRecord(usageUnknown);
	const input = asNumber(usage.in);
	const output = asNumber(usage.out);
	const cost = asNumber(usage.costUsd);
	const parts: string[] = [];
	if (input !== undefined) parts.push(`in ${Math.round(input)}`);
	if (output !== undefined) parts.push(`out ${Math.round(output)}`);
	if (cost !== undefined) parts.push(`$${cost.toFixed(4)}`);
	return parts.length > 0 ? parts.join(' · ') : undefined;
}

function snapshotToListItem(value: unknown): TaskListItemView | null {
	const rec = asRecord(value);
	const taskId = asString(rec.taskId) ?? asString(rec.id);
	if (!taskId) return null;
	return {
		taskId,
		agent: asString(rec.agent),
		state: asString(rec.state),
		brief: asString(rec.task) ?? asString(rec.brief) ?? asString(asRecord(rec.dispatch).prompt),
	};
}

function extractCompareSlots(rawResults: unknown, sharedTask?: string): CompareSlotView[] {
	if (!Array.isArray(rawResults)) return [];
	const out: CompareSlotView[] = [];
	rawResults.forEach((item, position) => {
		const rec = asRecord(item);
		const dispatch = asRecord(rec.dispatch);
		const durationMs = asNumber(rec.durationMs) ?? asNumber(rec.elapsedMs);
		const entry: CompareSlotView = {
			index: asNumber(rec.index) ?? position,
			agent: asString(rec.agent) ?? asString(rec.provider) ?? `slot-${position + 1}`,
			refused: asBoolean(rec.refused) ?? false,
		};
		const state = asString(rec.state);
		const reason = asString(rec.reason) ?? asString(rec.error);
		const answer = asString(rec.answer);
		const taskId = asString(rec.taskId);
		const model = modelFrom(rec) ?? modelFrom(dispatch);
		const mode = modeFrom(rec);
		if (state !== undefined) entry.state = state;
		if (reason !== undefined) entry.reason = reason;
		if (answer !== undefined) entry.answer = answer;
		else if (asString(rec.text) !== undefined) entry.answer = asString(rec.text);
		else if (entry.refused && reason) entry.answer = reason;
		else if (sharedTask && state === undefined) entry.answer = undefined;
		if (taskId !== undefined) entry.taskId = taskId;
		if (model !== undefined) entry.model = model;
		if (mode !== undefined) entry.mode = mode;
		if (durationMs !== undefined) entry.durationMs = durationMs;
		out.push(entry);
	});
	return out;
}

export function buildCardModel(toolName: string, phaseRaw: string, blockUnknown: unknown): CardModel {
	const phase: CardModel['phase'] =
		phaseRaw === 'preparing' || phaseRaw === 'start' || phaseRaw === 'result' ? phaseRaw : 'start';
	const block = asRecord(blockUnknown);

	let args: Record<string, unknown> = {};
	if (phase === 'preparing') {
		args = readPartialArgs(asRecord(block.args));
	} else if (phase === 'start') {
		args = parseJsonObject(block.argsRaw);
	} else {
		const call = asRecord(block.call);
		args = parseJsonObject(call.argsRaw ?? block.argsRaw);
	}

	const detailsRaw = block.meta !== undefined ? block.meta : block.details;
	const details = asRecord(detailsRaw);
	const task = asRecord(details.task);

	const resultText = phase === 'result' ? resultTextOf(block) : '';
	const errorInfo = asRecord(block.error);
	const isError = phase === 'result' && (asBoolean(block.isError) === true || block.error !== undefined);
	const refused = asBoolean(details.refused) === true;

	const taskSnapshotsRaw = Array.isArray(details.tasks) ? details.tasks : [];
	const tasksList = taskSnapshotsRaw
		.map(snapshotToListItem)
		.filter((item): item is TaskListItemView => item !== null);

	const compareInput = Array.isArray(args.agents) ? args.agents : [];
	const compareResults = extractCompareSlots(details.results, asString(args.task));
	const compareSlotCount =
		compareResults.length > 0
			? compareResults.length
			: compareInput.length > 0
				? compareInput.length
				: Array.isArray(args.taskIds)
					? args.taskIds.length
					: 0;

	const argsTaskIds = Array.isArray(args.taskIds)
		? args.taskIds.filter((value): value is string => typeof value === 'string' && value !== '')
		: [];

	const taskIds: string[] = [];
	const pushTaskId = (value: string | undefined): void => {
		if (value && !taskIds.includes(value)) taskIds.push(value);
	};
	pushTaskId(asString(task.taskId) ?? asString(task.id));
	pushTaskId(asString(details.taskId) ?? asString(args.taskId));
	for (const id of argsTaskIds) pushTaskId(id);
	for (const item of tasksList) pushTaskId(item.taskId);
	for (const item of compareResults) pushTaskId(item.taskId);
	for (const id of asStringArray(details.stopped)) pushTaskId(id);

	const taskState = asString(task.state) ?? (phase === 'result' ? asString(details.state) : undefined);
	const errorCode = asString(errorInfo.code);
	const steered = asBoolean(details.steered);
	const continued = asBoolean(details.continued);
	const timedOut = asBoolean(details.timedOut);
	const aborted = asBoolean(details.aborted);

	let state: CardVisualState;
	if (phase === 'preparing') state = 'preparing';
	else if (phase === 'start') state = 'running';
	else if (aborted || timedOut || errorCode === 'interrupted') state = 'stopped';
	else if (refused || steered === false || continued === false) state = 'refused';
	else if (isError) state = 'failed';
	else if (taskState === 'failed' || taskState === 'cancelled' || taskState === 'stopped') state = taskState;
	else if (taskState === 'done') state = 'done';
	else state = 'ok';

	let stateTextKey: CardModel['stateTextKey'] = 'row.ok';
	if (state === 'preparing') stateTextKey = 'row.preparing';
	else if (state === 'running') stateTextKey = 'row.running';
	else if (state === 'done') stateTextKey = 'row.done';
	else if (state === 'failed') stateTextKey = 'row.failed';
	else if (state === 'cancelled') stateTextKey = 'row.cancelled';
	else if (state === 'stopped') stateTextKey = timedOut ? 'row.timedOut' : 'row.stopped';
	else if (state === 'refused') stateTextKey = 'row.refused';
	else stateTextKey = 'row.ok';

	const agent =
		asString(task.agent) ??
		asString(details.agent) ??
		asString(args.agent) ??
		(compareInput.length === 1 ? asString(asRecord(compareInput[0]).agent) : undefined);

	const brief =
		asString(args.task) ??
		asString(args.prompt) ??
		asString(task.brief) ??
		(asString(asRecord(task.dispatch).prompt));

	const messageText = asString(args.message) ?? asString(args.text) ?? asString(args.prompt);
	const stoppedList = asStringArray(details.stopped);

	let promptText: string | undefined;
	if (toolName === 'external_agent_start') promptText = brief;
	else if (toolName === 'external_agent_compare') promptText = brief;
	else if (toolName === 'external_agent_steer' || toolName === 'external_agent_follow_up') promptText = messageText;
	else if (toolName === 'external_agent_wait') {
		promptText = argsTaskIds.length > 0 ? argsTaskIds.join(', ') : undefined;
	} else if (toolName === 'external_agent_stop' && asBoolean(args.all) === true) {
		promptText = 'all tasks';
	}

	const slotCountForTitle = compareSlotCount;
	const summaryParts: string[] = [];
	if (toolName === 'external_agent_compare') {
		summaryParts.push(`${slotCountForTitle} slots`);
	} else if (taskIds.length > 0) {
		summaryParts.push(taskIds.slice(0, 3).join(', ') + (taskIds.length > 3 ? ` +${taskIds.length - 3}` : ''));
	}
	if (brief && (toolName === 'external_agent_start' || toolName === 'external_agent_compare')) {
		summaryParts.push(truncate(firstLine(brief), 56));
	} else if (promptText && promptText !== summaryParts[0]) {
		summaryParts.push(truncate(firstLine(promptText), 56));
	}

	const usageLine = formatUsage(task.usage ?? details.usage);
	const template = asString(args.template) ?? asString(task.template) ?? asString(asRecord(task.dispatch).template);
	const isolate = asBoolean(args.isolate) ?? (task.worktree !== undefined || args.worktree !== undefined ? true : undefined);
	const mode = modeFrom(args) ?? modeFrom(task) ?? modeFrom(asRecord(task.dispatch));
	const model = modelFrom(task) ?? modelFrom(args);
	const effort = effortFrom(args) ?? effortFrom(task);
	const notifyMode = asString(args.notify) ?? asString(task.notify);

	const textOut = resultText || (phase === 'result' ? '' : promptText ?? '');

	return {
		toolName,
		phase,
		running: phase !== 'result',
		state,
		stateTextKey,
		...(agent !== undefined ? { agent } : {}),
		taskIds,
		...(taskIds[0] !== undefined ? { primaryTaskId: taskIds[0] } : {}),
		...(brief !== undefined ? { brief } : {}),
		...(promptText !== undefined ? { promptText } : {}),
		...(mode !== undefined ? { mode } : {}),
		...(model !== undefined ? { model } : {}),
		...(effort !== undefined ? { effort } : {}),
		...(template !== undefined ? { template } : {}),
		...(isolate !== undefined ? { isolate } : {}),
		...(notifyMode !== undefined ? { notify: notifyMode } : {}),
		refused,
		isError,
		...(steered !== undefined ? { steered } : {}),
		...(continued !== undefined ? { continued } : {}),
		stoppedList,
		...(timedOut !== undefined ? { timedOut } : {}),
		...(aborted !== undefined ? { aborted } : {}),
		...(details.stalled !== undefined ? { stalled: details.stalled === false ? null : asString(details.stalled) ?? null } : {}),
		text: textOut,
		...(taskState !== undefined ? { taskState } : {}),
		...(usageLine !== undefined ? { usageLine } : {}),
		compareResults,
		compareSlotCount,
		tasksList,
		summaryText: summaryParts.join(' · '),
	};
}

function asStringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : [];
}

export function toolTitleForModel(
	model: CardModel,
	translate: (key: FleetKey, params?: Record<string, unknown>) => string,
): string {
	switch (model.toolName as ExternalAgentToolName) {
		case 'external_agent_start':
			return model.agent ? `${translate('row.start')} · ${model.agent}` : translate('row.start');
		case 'external_agent_status':
			return model.primaryTaskId ? `${translate('row.status')} · ${model.primaryTaskId}` : translate('row.status');
		case 'external_agent_wait':
			return model.taskIds.length > 0 ? `${translate('row.wait')} · ${model.taskIds.length}` : translate('row.wait');
		case 'external_agent_compare':
			return model.compareSlotCount > 0
				? `${translate('row.compare')} · ${model.compareSlotCount} ${translate('row.slots')}`
				: translate('row.compare');
		case 'external_agent_steer':
			return model.primaryTaskId ? `${translate('row.steer')} · ${model.primaryTaskId}` : translate('row.steer');
		case 'external_agent_follow_up':
			return model.primaryTaskId ? `${translate('row.followUp')} · ${model.primaryTaskId}` : translate('row.followUp');
		case 'external_agent_stop':
			return model.primaryTaskId ? `${translate('row.stop')} · ${model.primaryTaskId}` : translate('row.stop');
		default:
			return translate('row.status');
	}
}
