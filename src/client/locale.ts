export const NS = 'external-agent' as const;

export const en = {
	'tab.title': 'External agents',
	'tab.titleWithCount': 'External agents · {count}',
	'guide.title': 'External agents',
	'guide.desc': 'Live board of external coding agent tasks for this session',
	'command.fleet': 'Fleet board',
	'command.fleet.desc': 'Open the live external agents Fleet board in the right sidebar',
	'activity.title': 'External agents',

	'row.start': 'External Agent',
	'row.status': 'Fleet status',
	'row.wait': 'Wait',
	'row.compare': 'Compare',
	'row.steer': 'Steer',
	'row.followUp': 'Follow-up',
	'row.stop': 'Stop',
	'row.slots': 'slots',

	'row.preparing': 'Dispatching ...',
	'row.running': 'running',
	'row.done': 'done',
	'row.failed': 'failed',
	'row.cancelled': 'cancelled',
	'row.stopped': 'stopped',
	'row.timedOut': 'timed out',
	'row.refused': 'refused',
	'row.ok': 'ok',
	'row.error': 'error',
	'row.idle': 'idle',

	'btn.openFleet': 'Open in Fleet',
	'btn.stop': 'Stop',
	'btn.stopping': 'Stopping…',
	'btn.confirmStop': 'Confirm stop?',
	'btn.details': 'Details',
	'btn.hideDetails': 'Hide',
	'btn.steer': 'Steer',
	'btn.followUp': 'Follow-up',
	'btn.close': 'Close session',
	'btn.readStart': 'Read from start',
	'btn.nextPage': 'Next page',
	'btn.loading': 'Loading…',
	'btn.refresh': 'Refresh',
	'btn.compare': 'Compare',
	'btn.exitCompare': 'Exit compare',
	'btn.compareSelected': 'Compare selected',
	'btn.send': 'Send',
	'btn.showAll': 'Show all',
	'btn.clear': 'Clear',

	'panel.running': 'running',
	'panel.idle': 'idle sessions',
	'panel.ended': 'ended',
	'panel.live': 'Live',
	'panel.reconnecting': 'Reconnecting',
	'panel.tokensIn': 'in',
	'panel.tokensOut': 'out',
	'panel.tokensCached': 'cached',
	'panel.cliCost': 'CLI-reported',

	'filter.active': 'Active',
	'filter.all': 'All',
	'filter.ended': 'Ended',

	'empty.active': 'No active external agents',
	'empty.all': 'No external agents in this session yet',
	'empty.ended': 'No finished external agents',
	'empty.hint': 'Ask the agent to dispatch work with external_agent_start and tasks will appear here live.',

	'card.task': 'Task',
	'card.prompt': 'Prompt',
	'card.receipt': 'Result',
	'card.answer': 'Answer',
	'card.worktree': 'worktree',
	'card.quiet': 'quiet {time}',
	'card.message': 'Message',

	'stall.quiet': 'stalled: quiet',
	'stall.struggling': 'struggling',

	'page.partial': 'Showing part of the answer · {length} chars total',

	'composer.steerPlaceholder': 'Steer message…',
	'composer.followUpPlaceholder': 'Follow-up prompt…',
	'composer.unavailable': 'Steering and follow-up are unavailable for this task state.',

	'compare.selected': '{count} selected (2–4)',
	'compare.hint': 'Select 2–4 tasks to compare their answers',
	'compare.loading': 'Loading answers…',
} as const;

export type FleetKey = keyof typeof en;

export const zh: Record<FleetKey, string> = {
	'tab.title': '外部智能体',
	'tab.titleWithCount': '外部智能体 · {count}',
	'guide.title': '外部智能体',
	'guide.desc': '当前会话外部编程智能体任务的实时面板',
	'command.fleet': '外部舰队面板',
	'command.fleet.desc': '在右侧边栏打开外部智能体实时舰队面板',
	'activity.title': '外部智能体',

	'row.start': '外部智能体',
	'row.status': '舰队状态',
	'row.wait': '等待任务',
	'row.compare': '对比',
	'row.steer': '中途引导',
	'row.followUp': '追问',
	'row.stop': '停止',
	'row.slots': '个槽位',

	'row.preparing': 'Dispatching ...',
	'row.running': '运行中',
	'row.done': '已完成',
	'row.failed': '失败',
	'row.cancelled': '已取消',
	'row.stopped': '已停止',
	'row.timedOut': '已超时',
	'row.refused': '已拒绝',
	'row.ok': '成功',
	'row.error': '错误',
	'row.idle': '空闲',

	'btn.openFleet': '在 Fleet 中打开',
	'btn.stop': '停止',
	'btn.stopping': '正在停止…',
	'btn.confirmStop': '确认停止？',
	'btn.details': '详情',
	'btn.hideDetails': '收起',
	'btn.steer': '引导',
	'btn.followUp': '追问',
	'btn.close': '关闭会话',
	'btn.readStart': '从头读取',
	'btn.nextPage': '下一页',
	'btn.loading': '加载中…',
	'btn.refresh': '刷新',
	'btn.compare': '对比',
	'btn.exitCompare': '退出对比',
	'btn.compareSelected': '对比所选',
	'btn.send': '发送',
	'btn.showAll': '查看全部',
	'btn.clear': '清除',

	'panel.running': '运行中',
	'panel.idle': '空闲会话',
	'panel.ended': '已结束',
	'panel.live': '实时连接',
	'panel.reconnecting': '正在重连',
	'panel.tokensIn': '输入',
	'panel.tokensOut': '输出',
	'panel.tokensCached': '缓存',
	'panel.cliCost': 'CLI 报告',

	'filter.active': '进行中',
	'filter.all': '全部',
	'filter.ended': '已结束',

	'empty.active': '暂无运行中的外部智能体',
	'empty.all': '当前会话还没有外部智能体任务',
	'empty.ended': '暂无已结束的外部智能体任务',
	'empty.hint': '让模型通过 external_agent_start 派发任务后，这里会实时显示进度。',

	'card.task': '任务',
	'card.prompt': '提示词',
	'card.receipt': '结果回执',
	'card.answer': '回答',
	'card.worktree': 'worktree',
	'card.quiet': '静默 {time}',
	'card.message': '消息',

	'stall.quiet': '疑似停滞：长时间静默',
	'stall.struggling': '进展受阻',

	'page.partial': '当前仅显示部分内容 · 完整长度 {length} 字符',

	'composer.steerPlaceholder': '输入引导消息…',
	'composer.followUpPlaceholder': '输入追问提示词…',
	'composer.unavailable': '当前任务状态不支持引导或追问。',

	'compare.selected': '已选 {count} 项（2–4 项）',
	'compare.hint': '选择 2–4 个任务并排对比它们的回答',
	'compare.loading': '正在加载回答…',
};

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
	interface LocaleNamespaceMap {
		'external-agent': FleetKey;
	}
}

export function fallbackT(key: FleetKey, params?: Record<string, unknown>): string {
	let text: string = en[key] ?? key;
	if (params) {
		for (const [name, value] of Object.entries(params)) {
			text = text.split(`{${name}}`).join(String(value));
		}
	}
	return text;
}

export function registerLocale(ctx: {
	locale: {
		register(
			ns: typeof NS,
			dicts: { en: Record<FleetKey, string>; zh: Record<FleetKey, string> },
		): () => void;
	};
}): () => void {
	return ctx.locale.register(NS, { en, zh });
}
