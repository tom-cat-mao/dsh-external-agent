export type StateDotKind = 'done' | 'warning' | 'ongoing' | 'error' | 'idle';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
	return isPlainObject(value) ? value : {};
}

export function asString(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
	return typeof value === 'boolean' ? value : undefined;
}

export function parseJsonObject(raw: unknown): Record<string, unknown> {
	if (typeof raw !== 'string' || raw.trim() === '') return {};
	try {
		return asRecord(JSON.parse(raw) as unknown);
	} catch {
		return {};
	}
}

export function firstLine(text: string): string {
	const index = text.indexOf('\n');
	return (index === -1 ? text : text.slice(0, index)).trim();
}

export function truncate(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function formatDuration(ms: number): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '0s';
	const totalSeconds = Math.floor(ms / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (totalMinutes < 60) return `${totalMinutes}m ${String(seconds).padStart(2, '0')}s`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

export function formatQuietDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms < 60000) return '0m';
	const minutes = Math.floor(ms / 60000);
	if (minutes < 60) return `${minutes}m`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function trimCompact(value: number, divisor: number): string {
	const scaled = value / divisor;
	return scaled < 10 ? String(Math.round(scaled * 10) / 10) : String(Math.round(scaled));
}

export function formatCompact(value: number | undefined): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
	if (value < 0) return '0';
	if (value < 1000) return String(Math.round(value));
	if (value < 1_000_000) return `${trimCompact(value, 1000)}k`;
	if (value < 1_000_000_000) return `${trimCompact(value, 1_000_000)}M`;
	return `${trimCompact(value, 1_000_000_000)}B`;
}

export function formatCostUsd(value: number | undefined): string | null {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
	return `$${value.toFixed(4)}`;
}

export function shortModel(model: string | undefined): string {
	if (!model) return '';
	const slash = model.lastIndexOf('/');
	return slash >= 0 && slash < model.length - 1 ? model.slice(slash + 1) : model;
}

export function shortenCwd(cwd: string | undefined, home?: string): string {
	if (!cwd) return '';
	const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
	const normalizedHome = home ? home.replace(/\\/g, '/').replace(/\/+$/, '') : '';
	if (normalizedHome && normalized === normalizedHome) return '~';
	if (normalizedHome && normalized.startsWith(`${normalizedHome}/`)) {
		const rest = normalized.slice(normalizedHome.length + 1);
		const segments = rest.split('/').filter(Boolean);
		if (segments.length > 3) return `~/…/${segments.slice(-2).join('/')}`;
		return `~/${rest}`;
	}
	const segments = normalized.split('/').filter(Boolean);
	if (segments.length <= 2) return normalized.startsWith('/') ? normalized : segments.join('/');
	return `…/${segments.slice(-2).join('/')}`;
}

export function stateDotKind(state: string, stallKind?: string | null, isError?: boolean): StateDotKind {
	if (isError || state === 'failed' || state === 'error') return 'error';
	if (stallKind === 'quiet' || stallKind === 'struggling') return 'warning';
	if (state === 'running' || state === 'preparing' || state === 'ongoing') return 'ongoing';
	if (state === 'done' || state === 'ok') return 'done';
	return 'idle';
}

export function isEndedState(state: string): boolean {
	return state === 'done' || state === 'failed' || state === 'cancelled' || state === 'stopped' || state === 'error';
}

const AGENT_FAMILIES = ['pi', 'codex', 'claude', 'kimi', 'codebuddy', 'qoder', 'dsh'] as const;

export function agentAccentClass(agent: string | undefined): string {
	if (!agent) return 'ea-agent-other';
	const normalized = agent.toLowerCase();
	for (const family of AGENT_FAMILIES) {
		if (normalized === family || normalized.startsWith(`${family}-`)) return `ea-agent-${family}`;
	}
	return 'ea-agent-other';
}
