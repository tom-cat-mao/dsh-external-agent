import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { EXTERNAL_AGENT_TOOL_NAMES } from '../src/ui-types.ts';
import { en, zh } from '../src/client/locale.ts';
import { cssText } from '../src/client/styles.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_PLATFORM_MODULES = [
	'react',
	'react/jsx-runtime',
	'react-dom',
	'react-dom/client',
	'@deepseek-ai/cordis',
	'cordis',
	'zod',
	'@tanstack/react-virtual',
	'@deepseek-ai/dsh-client-store',
	'@deepseek-ai/dsh-client-ui-slots',
	'@deepseek-ai/dsh-client-ui-primitives',
	'@deepseek-ai/dsh-client-ui-dockkit',
];

interface BuildClientModule {
	buildClient(options?: { rootDir?: string }): Promise<{ outfile: string; code: string }>;
	verifyClientBundle(code: string): unknown;
	PLATFORM_MODULES: string[];
}

interface BundleRecord {
	id: string;
	factory: (require: (specifier: string) => unknown) => ClientExports;
}

interface RegisteredSlot {
	options: Record<string, any>;
	component: (props: any) => unknown;
}

interface ClientExports {
	name?: string;
	inject: string[];
	apply(ctx: unknown): void;
}

interface ElementNode {
	type: unknown;
	props: Record<string, any>;
}

function isElement(value: unknown): value is ElementNode {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		'props' in (value as Record<string, unknown>) &&
		typeof (value as { props?: unknown }).props === 'object' &&
		(value as { props?: unknown }).props !== null
	);
}

function depsEqual(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
	if (!a || !b || a.length !== b.length) return false;
	return a.every((item, index) => Object.is(item, b[index]));
}

interface EffectSlot {
	kind: 'effect';
	deps: unknown[] | undefined;
	cleanup?: () => void;
}

interface StateSlot {
	kind: 'state';
	value: unknown;
}

interface MemoSlot {
	kind: 'memo';
	deps: unknown[] | undefined;
	value: unknown;
}

interface RefSlot {
	kind: 'ref';
	ref: { current: unknown };
}

type HookSlot = EffectSlot | StateSlot | MemoSlot | RefSlot | undefined;

class HookHarness {
	private readonly runtime: HarnessRuntime;
	private readonly renderComponent: () => unknown;
	private readonly slots: HookSlot[] = [];
	private cursor = 0;
	private effectQueue: Array<{ slot: EffectSlot; fn: () => unknown }> = [];
	private rendering = false;
	private pendingRender = false;
	private disposed = false;
	output: unknown;

	constructor(runtime: HarnessRuntime, renderComponent: () => unknown) {
		this.runtime = runtime;
		this.renderComponent = renderComponent;
	}

	useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
		const index = this.cursor++;
		let slot = this.slots[index] as StateSlot | undefined;
		if (!slot || slot.kind !== 'state') {
			slot = {
				kind: 'state',
				value: typeof initial === 'function' ? (initial as () => T)() : initial,
			};
			this.slots[index] = slot;
		}
		const target = slot;
		const setValue = (next: T | ((prev: T) => T)): void => {
			if (this.disposed) return;
			const nextValue =
				typeof next === 'function' ? (next as (prev: T) => T)(target.value as T) : next;
			if (Object.is(target.value, nextValue)) return;
			target.value = nextValue;
			this.rerender();
		};
		return [target.value as T, setValue];
	}

	useRef<T>(initial: T): { current: T } {
		const index = this.cursor++;
		let slot = this.slots[index] as RefSlot | undefined;
		if (!slot || slot.kind !== 'ref') {
			slot = { kind: 'ref', ref: { current: initial } };
			this.slots[index] = slot;
		}
		return slot.ref as { current: T };
	}

	useMemo<T>(factory: () => T, deps?: unknown[]): T {
		const index = this.cursor++;
		let slot = this.slots[index] as MemoSlot | undefined;
		if (!slot || slot.kind !== 'memo') {
			slot = { kind: 'memo', deps, value: factory() };
			this.slots[index] = slot;
			return slot.value as T;
		}
		if (!depsEqual(slot.deps, deps)) {
			slot.deps = deps;
			slot.value = factory();
		}
		return slot.value as T;
	}

	useEffect(fn: () => unknown, deps?: unknown[]): void {
		const index = this.cursor++;
		let slot = this.slots[index] as EffectSlot | undefined;
		if (!slot || slot.kind !== 'effect') {
			slot = { kind: 'effect', deps };
			this.slots[index] = slot;
			this.effectQueue.push({ slot, fn });
			return;
		}
		if (!depsEqual(slot.deps, deps)) {
			slot.deps = deps;
			this.effectQueue.push({ slot, fn });
		}
	}

	useSyncExternalStore<T>(
		subscribe: (listener: () => void) => () => void,
		getSnapshot: () => T,
	): T {
		const value = getSnapshot();
		this.useEffect(() => subscribe(() => this.rerender()), [subscribe]);
		return value;
	}

	rerender(): void {
		if (this.disposed) return;
		if (this.rendering) {
			this.pendingRender = true;
			return;
		}
		let guard = 0;
		this.rendering = true;
		try {
			do {
				this.pendingRender = false;
				this.renderOnce();
				guard += 1;
			} while (this.pendingRender && guard < 30);
			if (guard >= 30) throw new Error('HookHarness exceeded render loop guard (30 passes)');
		} finally {
			this.rendering = false;
		}
	}

	private renderOnce(): void {
		const previousRuntime = this.runtime.current;
		this.runtime.current = this;
		try {
			this.cursor = 0;
			this.effectQueue = [];
			this.output = this.renderComponent();
			const queued = this.effectQueue;
			this.effectQueue = [];
			for (const item of queued) {
				if (this.disposed) break;
				if (typeof item.slot.cleanup === 'function') {
					const previous = item.slot.cleanup;
					item.slot.cleanup = undefined;
					previous();
				}
				const cleanup = item.fn();
				item.slot.cleanup = typeof cleanup === 'function' ? (cleanup as () => void) : undefined;
			}
		} finally {
			this.runtime.current = previousRuntime;
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (let i = this.slots.length - 1; i >= 0; i -= 1) {
			const slot = this.slots[i];
			if (slot && slot.kind === 'effect' && typeof slot.cleanup === 'function') {
				const cleanup = slot.cleanup;
				slot.cleanup = undefined;
				cleanup();
			}
		}
	}
}

interface HarnessRuntime {
	current: HookHarness | null;
}

function createHookMocks(runtime: HarnessRuntime) {
	const reactMock = {
		useState: (init: unknown) => {
			if (runtime.current) return runtime.current.useState(init);
			const value = typeof init === 'function' ? (init as () => unknown)() : init;
			return [value, () => {}];
		},
		useEffect: (fn: () => unknown, deps?: unknown[]) => {
			if (runtime.current) runtime.current.useEffect(fn, deps);
		},
		useLayoutEffect: (fn: () => unknown, deps?: unknown[]) => {
			if (runtime.current) runtime.current.useEffect(fn, deps);
		},
		useMemo: (fn: () => unknown, deps?: unknown[]) =>
			runtime.current ? runtime.current.useMemo(fn, deps) : fn(),
		useCallback: (fn: unknown, _deps?: unknown[]) => fn,
		useRef: (value: unknown) =>
			runtime.current ? runtime.current.useRef(value) : { current: value },
		useSyncExternalStore: (_sub: unknown, getSnapshot: () => unknown) =>
			runtime.current
				? runtime.current.useSyncExternalStore(_sub as (cb: () => void) => () => void, getSnapshot)
				: getSnapshot(),
		createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
			type,
			props: { ...(props ?? {}), children },
		}),
		Fragment: 'Fragment',
	};
	const jsxMock = {
		jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props: props ?? {} }),
		jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props: props ?? {} }),
		Fragment: 'Fragment',
	};
	const componentCache = new Map<string, (props: unknown) => { type: string; props: unknown }>();
	const primitivesMock = new Proxy(
		{},
		{
			get(_target, key) {
				if (typeof key !== 'string') return undefined;
				let component = componentCache.get(key);
				if (!component) {
					component = (props: unknown) => ({ type: `primitive:${key}`, props });
					componentCache.set(key, component);
				}
				return component;
			},
		},
	);
	return { reactMock, jsxMock, primitivesMock };
}

function makeStrictRequire(runtime: HarnessRuntime) {
	const { reactMock, jsxMock, primitivesMock } = createHookMocks(runtime);
	return (specifier: string): unknown => {
		if (!EXPECTED_PLATFORM_MODULES.includes(specifier)) {
			throw new Error(`Bundle required module outside PLATFORM_MODULES: ${specifier}`);
		}
		if (specifier === 'react') return reactMock;
		if (specifier === 'react/jsx-runtime') return jsxMock;
		if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitivesMock;
		return {};
	};
}

function loadBundleFromCode(code: string, runtime: HarnessRuntime): ClientExports {
	let captured: BundleRecord | undefined;
	runInNewContext(
		code,
		{
			window: {
				__ModuleLoader__: {
					load(record: BundleRecord) {
						captured = record;
					},
				},
			},
			EventSource: VmFakeEventSource,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			queueMicrotask,
			console,
		},
		{ filename: 'lib/client.js' },
	);
	assert.ok(captured, '__ModuleLoader__.load was called');
	const record = captured as unknown as BundleRecord;
	assert.equal(record.id, 'dsh-external-agent');
	assert.equal(typeof record.factory, 'function');
	return record.factory(makeStrictRequire(runtime));
}

function walkElements(node: unknown, visit: (element: ElementNode) => void, seen = new Set<unknown>()): void {
	if (node === null || node === undefined || typeof node !== 'object') return;
	if (seen.has(node)) return;
	seen.add(node);
	if (Array.isArray(node)) {
		for (const item of node) walkElements(item, visit, seen);
		return;
	}
	if (isElement(node)) {
		visit(node);
		walkElements(node.props.children, visit, seen);
		walkElements(node.props.headerAccessory, visit, seen);
		walkElements(node.props.collapsedContent, visit, seen);
	}
}

function leafText(value: unknown): string {
	if (value === null || value === undefined || typeof value === 'boolean') return '';
	if (typeof value === 'string' || typeof value === 'number') return String(value);
	if (Array.isArray(value)) return value.map(leafText).join('');
	if (isElement(value)) return leafText(value.props.children);
	return '';
}

function allText(root: unknown): string {
	const parts: string[] = [];
	walkElements(root, (el) => {
		const child = leafText(el.props.children).trim();
		if (child) parts.push(child);
		if (typeof el.props.title === 'string' && el.props.title) parts.push(el.props.title);
	});
	return parts.join('\n');
}

function findAll(root: unknown, predicate: (element: ElementNode) => boolean): ElementNode[] {
	const matches: ElementNode[] = [];
	walkElements(root, (el) => {
		if (predicate(el)) matches.push(el);
	});
	return matches;
}

function findButton(root: unknown, label: string): ElementNode | undefined {
	return findAll(
		root,
		(el) => el.type === 'button' && leafText(el).trim() === label,
	)[0];
}

function findDisclosureRow(root: unknown): ElementNode {
	const rows = findAll(
		root,
		(el) =>
			typeof el.props.onToggle === 'function' &&
			typeof el.props.title === 'string' &&
			typeof el.props.open === 'boolean',
	);
	assert.ok(rows.length > 0, 'DisclosureRow element found');
	return rows[0]!;
}

function dictTranslate(key: string, params?: Record<string, unknown>): string {
	let text: string = (en as unknown as Record<string, string>)[key] ?? key;
	if (params) {
		for (const [name, value] of Object.entries(params)) {
			text = text.split(`{${name}}`).join(String(value));
		}
	}
	return text;
}

function makeDisposerBucket() {
	const disposers: Array<() => unknown> = [];
	let disposed = false;
	const once = (fn: () => unknown): (() => void) => {
		let called = false;
		const wrapped = () => {
			if (called) return;
			called = true;
			fn();
		};
		disposers.push(wrapped);
		return wrapped;
	};
	return {
		once,
		runAll() {
			if (disposed) return;
			disposed = true;
			for (let i = disposers.length - 1; i >= 0; i -= 1) {
				try {
					disposers[i]!();
				} catch {
					// Cleanup must be best-effort.
				}
			}
			disposers.length = 0;
		},
	};
}

function createMockContext(options: { omitOptional?: boolean; sidebarThrows?: boolean } = {}) {
	const bucket = makeDisposerBucket();
	const slotRegs: RegisteredSlot[] = [];
	const slotInjects: string[] = [];
	const tabDefs: Array<Record<string, unknown>> = [];
	const locales: Array<{ ns: string; dicts: Record<string, Record<string, string>> }> = [];
	const commands: Array<Record<string, any>> = [];
	const decorations: Array<Record<string, any>> = [];
	const activities: Array<Record<string, any>> = [];
	const openedTabs: string[] = [];
	const dictsByNs = new Map<string, Record<string, Record<string, string>>>();

	const ctx: Record<string, any> = {
		effect(fn: () => unknown) {
			const cleanup = fn();
			if (typeof cleanup === 'function') return bucket.once(cleanup as () => unknown);
			return () => {};
		},
		on() {
			return bucket.once(() => {});
		},
		get(name: string) {
			return ctx[name];
		},
		inject(keys: string[], callback: (scope: unknown) => unknown) {
			const missing = keys.some((key) => ctx[key] === undefined || ctx[key] === null);
			if (missing) return { dispose() {} };
			const result = callback(ctx);
			void result;
			return { dispose() {} };
		},
		slots: {
			register(regOptions: Record<string, unknown>, component: (props: any) => unknown) {
				slotRegs.push({ options: regOptions, component });
				return bucket.once(() => {});
			},
			inject(key: string, callback: () => () => void) {
				slotInjects.push(key);
				const cleanup = callback();
				if (typeof cleanup === 'function') bucket.once(cleanup);
				return () => cleanup?.();
			},
		},
		locale: {
			register(ns: string, dicts: Record<string, Record<string, string>>) {
				locales.push({ ns, dicts });
				dictsByNs.set(ns, dicts);
				return bucket.once(() => {});
			},
			bind(ns: string) {
				return (key: string, params?: Record<string, unknown>) => {
					const dict: Record<string, string> = dictsByNs.get(ns)?.en ?? en;
					let text: string = dict[key] ?? key;
					if (params) {
						for (const [name, value] of Object.entries(params)) {
							text = text.split(`{${name}}`).join(String(value));
						}
					}
					return text;
				};
			},
			getSnapshot() {
				return { revision: 1, active: 'en' };
			},
			subscribe() {
				return () => {};
			},
		},
	};

	if (!options.omitOptional) {
		ctx.sidebarRight = {
			openTab(kind: string) {
				if (options.sidebarThrows) throw new Error('No foreground session surface mounted');
				openedTabs.push(kind);
			},
		};
		ctx.sidebarRightTabs = {
			register(def: Record<string, unknown>) {
				tabDefs.push(def);
				return bucket.once(() => {});
			},
		};
		ctx.commandUi = {
			register(contribution: Record<string, unknown>) {
				commands.push(contribution);
				return bucket.once(() => {});
			},
			decorate(decoration: Record<string, unknown>) {
				decorations.push(decoration);
				return bucket.once(() => {});
			},
		};
		ctx.sessionPanelActivities = {
			register(activity: Record<string, unknown>) {
				activities.push(activity);
				return bucket.once(() => {});
			},
		};
	}

	return {
		ctx,
		slotRegs,
		slotInjects,
		tabDefs,
		locales,
		commands,
		decorations,
		activities,
		openedTabs,
		disposeAll: () => bucket.runAll(),
	};
}

class VmFakeEventSource {
	static instances: VmFakeEventSource[] = [];
	readonly url: string;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onopen: (() => void) | null = null;
	onerror: ((event?: unknown) => void) | null = null;
	closed = false;

	constructor(url: string) {
		this.url = url;
		VmFakeEventSource.instances.push(this);
	}

	close(): void {
		this.closed = true;
	}

	emitFrame(frame: unknown): void {
		this.onmessage?.({ data: JSON.stringify(frame) });
	}
}

async function flushAsync(): Promise<void> {
	await new Promise<void>((resolve) => setTimeout(resolve, 5));
}

let cachedBundleCode: string | undefined;
function getBuiltClientCode(): string {
	if (!cachedBundleCode) {
		cachedBundleCode = readFileSync(join(ROOT, 'lib/client.js'), 'utf8');
	}
	return cachedBundleCode;
}

test('build scripts produce valid host ESM and client module-table bundles', async () => {
	execFileSync(process.execPath, ['scripts/build-client.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 60_000 });
	assert.ok(existsSync(join(ROOT, 'lib/client.js')));
	assert.ok(readFileSync(join(ROOT, 'lib/client.js'), 'utf8').length > 1000);

	execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 60_000 });
	const hostPath = join(ROOT, 'lib/index.js');
	const clientPath = join(ROOT, 'lib/client.js');
	assert.ok(existsSync(hostPath) && readFileSync(hostPath, 'utf8').length > 0);

	const buildModuleUrl = pathToFileURL(join(ROOT, 'scripts/build-client.mjs')).href;
	const buildModule = (await import(buildModuleUrl)) as unknown as BuildClientModule;
	assert.deepEqual(buildModule.PLATFORM_MODULES, EXPECTED_PLATFORM_MODULES);

	const built = await buildModule.buildClient();
	cachedBundleCode = built.code;
	assert.ok(built.code.length > 1000);

	const capturedDirect = buildModule.verifyClientBundle(built.code);
	assert.ok(capturedDirect);

	const code = getBuiltClientCode();
	assert.doesNotMatch(code, /["']node:/);
	assert.doesNotMatch(code, /^\s*import\s+(?:[\w*{]|from\b|["'])/m);
	assert.doesNotMatch(code, /require\(\s*["']@earendil-works/);

	const exportsFromVm = loadBundleFromCode(code, { current: null });
	assert.equal(typeof exportsFromVm.apply, 'function');
	assert.deepEqual([...exportsFromVm.inject], ['slots', 'locale']);
	assert.equal(exportsFromVm.name, 'dsh-external-agent');

	const hostExports = (await import(pathToFileURL(hostPath).href)) as Record<string, unknown>;
	assert.equal(typeof hostExports.apply, 'function');
});

test('client apply registers all seats, locale, commands and optional services without throwing', async () => {
	execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 60_000 });
	const runtime: HarnessRuntime = { current: null };
	const clientExports = loadBundleFromCode(getBuiltClientCode(), runtime);
	const mock = createMockContext();

	try {
		clientExports.apply(mock.ctx);

		const toolRegs = mock.slotRegs.filter((reg) => reg.options.name === 'tool.call.toolview');
		assert.equal(toolRegs.length, 7);
		assert.deepEqual(
			toolRegs.map((reg) => reg.options.key).sort(),
			[...EXTERNAL_AGENT_TOOL_NAMES].sort(),
		);
		for (const reg of toolRegs) {
			assert.equal(reg.options.locale, 'external-agent');
			assert.equal(typeof reg.options.inject, 'function');
			assert.equal(typeof reg.component, 'function');
		}

		const paneReg = mock.slotRegs.find((reg) => reg.options.name === 'sidebar.right.pane.tab');
		assert.ok(paneReg);
		assert.equal(paneReg!.options.key, 'external-agents');
		assert.equal(paneReg!.options.locale, 'external-agent');

		const titleReg = mock.slotRegs.find(
			(reg) => reg.options.name === 'sidebar.right.pane.tab.title',
		);
		assert.ok(titleReg);
		assert.equal(titleReg!.options.key, 'external-agents');

		assert.equal(mock.tabDefs.length, 1);
		const def = mock.tabDefs[0]!;
		assert.equal(def.id, 'external-agents');
		assert.equal(def.kind, 'external-agents');
		assert.equal(def.multiple, true);
		assert.equal(def.keepMounted, true);
		assert.equal(typeof def.title, 'function');
		assert.equal((def.title as () => string)(), 'External agents');

		const registeredLocale = mock.locales.find((entry) => entry.ns === 'external-agent');
		assert.ok(registeredLocale);
		assert.deepEqual(Object.keys(registeredLocale!.dicts.zh).sort(), Object.keys(registeredLocale!.dicts.en).sort());
		assert.deepEqual(Object.keys(registeredLocale!.dicts.en).sort(), Object.keys(en).sort());
		assert.deepEqual(Object.keys(registeredLocale!.dicts.zh).sort(), Object.keys(zh).sort());

		assert.equal(mock.commands.length, 1);
		const fleetCommand = mock.commands[0]!;
		assert.equal(fleetCommand.name, 'fleet');
		assert.equal(fleetCommand.ui.kind, 'action');
		fleetCommand.ui.run({ sessionId: 'sess-cmd' });
		assert.deepEqual(mock.openedTabs, ['external-agents']);
		assert.equal(fleetCommand.available({ sessionId: 'sess-cmd' }), true);
		assert.equal(typeof fleetCommand.label(), 'string');

		assert.equal(mock.decorations.length, 1);
		const decoration = mock.decorations[0]!;
		assert.equal(decoration.name, 'external-agents');
		assert.equal(decoration.ui.kind, 'action');
		decoration.ui.run({ sessionId: 'sess-cmd' });
		assert.deepEqual(mock.openedTabs, ['external-agents', 'external-agents']);

		// Injected openFleet callback focuses task in shared store and opens the sidebar tab.
		const startReg = toolRegs.find((reg) => reg.options.key === 'external_agent_start')!;
		const cardInjected = startReg.options.inject('sess-focus');
		cardInjected.openFleet('pi-4');
		assert.ok(mock.openedTabs.includes('external-agents'));

		assert.equal(mock.activities.length, 1);
		const activity = mock.activities[0]!;
		assert.equal(activity.id, 'external-agents');
		const observed = activity.observe('sess-unsubscribed');
		const firstItems = observed.getSnapshot();
		assert.ok(Array.isArray(firstItems));
		assert.equal(observed.getSnapshot(), firstItems);

		// Activity icon slot registration exists under matching key.
		const iconReg = mock.slotRegs.find(
			(reg) => reg.options.name === 'conversation.session.panel.activity.icon',
		);
		assert.ok(iconReg);
		assert.equal(iconReg!.options.key, 'external-agents');

		assert.ok(mock.slotInjects.includes('tool.call.toolview'));
	} finally {
		mock.disposeAll();
		mock.disposeAll();
	}

	// Missing optional services: apply never throws and core slots still mount.
	const minimal = createMockContext({ omitOptional: true });
	try {
		assert.doesNotThrow(() => clientExports.apply(minimal.ctx));
		assert.equal(
			minimal.slotRegs.filter((reg) => reg.options.name === 'tool.call.toolview').length,
			7,
		);
		assert.equal(minimal.locales.length, 1);
	} finally {
		minimal.disposeAll();
	}

	// sidebarRight.openTab throwing must never escape button/command handlers.
	const throwingSidebar = createMockContext({ sidebarThrows: true });
	try {
		assert.doesNotThrow(() => clientExports.apply(throwingSidebar.ctx));
		assert.doesNotThrow(() => throwingSidebar.commands[0]!.ui.run({ sessionId: 's' }));
		assert.doesNotThrow(() => throwingSidebar.commands[0]!.ui.run({ sessionId: 's' }));
	} finally {
		throwingSidebar.disposeAll();
	}
});

test('all 7 tool cards render across phases and wire Open Fleet, live Stop, and live SSE state', async () => {
	execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 60_000 });
	VmFakeEventSource.instances = [];
	const previousES = (globalThis as { EventSource?: unknown }).EventSource;
	(globalThis as { EventSource?: unknown }).EventSource = VmFakeEventSource;

	const runtime: HarnessRuntime = { current: null };
	const clientExports = loadBundleFromCode(getBuiltClientCode(), runtime);
	const mock = createMockContext();
	clientExports.apply(mock.ctx);
	const toolRegs = mock.slotRegs.filter((reg) => reg.options.name === 'tool.call.toolview');
	const harnesses: HookHarness[] = [];

	const renderCard = (props: Record<string, unknown>): HookHarness => {
		let currentProps = props;
		const reg = toolRegs.find((r) => r.options.key === props.toolName)!;
		const harness = new HookHarness(runtime, () => reg.component(currentProps));
		runtime.current = harness;
		try {
			harness.rerender();
		} finally {
			runtime.current = null;
		}
		harnesses.push(harness);
		return harness;
	};

	try {
		const startArgs: Record<string, Record<string, unknown>> = {
			external_agent_start: { agent: 'pi', task: 'Fix token refresh', mode: 'readonly', model: 'deepseek/deepseek-chat', effort: 'high', template: 'review', isolate: true, notify: 'steer' },
			external_agent_status: { taskId: 'pi-1' },
			external_agent_wait: { taskIds: ['pi-1', 'pi-2'] },
			external_agent_compare: { task: 'Design cache', agents: [{ agent: 'pi' }, { agent: 'codex' }, { agent: 'claude' }] },
			external_agent_steer: { taskId: 'pi-2', message: 'Focus on src/' },
			external_agent_follow_up: { taskId: 'pi-2', message: 'Add regression tests' },
			external_agent_stop: { taskId: 'pi-1' },
		};

		const resultBlocks: Record<string, Record<string, unknown>> = {
			external_agent_start: {
				call: { name: 'external_agent_start', argsRaw: JSON.stringify(startArgs.external_agent_start) },
				content: [{ type: 'text', text: 'Dispatched pi-1 (pi) · receipt body' }],
				isError: false,
				meta: { kind: 'external-agent-start', task: { taskId: 'pi-1', agent: 'pi', state: 'running', dispatch: { model: { requested: 'deepseek/deepseek-chat' }, requestedMode: 'readonly' } } },
			},
			external_agent_status: {
				call: { name: 'external_agent_status', argsRaw: '{"taskId":"pi-1"}' },
				content: [{ type: 'text', text: 'pi-1 running · latest answer preview' }],
				isError: false,
				meta: { kind: 'external-agent-status', task: { taskId: 'pi-1', agent: 'pi', state: 'running' } },
			},
			external_agent_wait: {
				call: { name: 'external_agent_wait', argsRaw: '{"taskIds":["pi-1","pi-2"]}' },
				content: [{ type: 'text', text: 'pi-1 done\npi-2 running' }],
				isError: false,
				meta: { kind: 'external-agent-wait', timedOut: false, aborted: false, stalled: false, tasks: [{ taskId: 'pi-1', agent: 'pi', state: 'done' }, { taskId: 'pi-2', agent: 'pi', state: 'running' }] },
			},
			external_agent_compare: {
				call: { name: 'external_agent_compare', argsRaw: JSON.stringify(startArgs.external_agent_compare) },
				content: [{ type: 'text', text: 'Compare summary report' }],
				isError: false,
				meta: {
					kind: 'external-agent-compare',
					timedOut: false,
					aborted: false,
					results: [
						{ index: 0, agent: 'pi', refused: false, state: 'done', answer: 'PI SLOT ANSWER', taskId: 'pi-1' },
						{ index: 1, agent: 'codex', refused: true, reason: 'CODEX REFUSED REASON' },
						{ index: 2, agent: 'claude', refused: false, state: 'done', answer: 'CLAUDE SLOT ANSWER' },
					],
				},
			},
			external_agent_steer: {
				call: { name: 'external_agent_steer', argsRaw: '{"taskId":"pi-2","message":"Focus on src/"}' },
				content: [{ type: 'text', text: 'Steer not applied: turn already ended' }],
				isError: false,
				meta: { steered: false, taskId: 'pi-2', state: 'done', reason: 'turn ended' },
			},
			external_agent_follow_up: {
				call: { name: 'external_agent_follow_up', argsRaw: '{"taskId":"pi-2","message":"Add regression tests"}' },
				content: [{ type: 'text', text: 'Follow-up turn started on pi-2' }],
				isError: false,
				meta: { continued: true, taskId: 'pi-2', state: 'running' },
			},
			external_agent_stop: {
				call: { name: 'external_agent_stop', argsRaw: '{"taskId":"pi-1"}' },
				content: [{ type: 'text', text: 'Stopped pi-1 cleanly' }],
				isError: false,
				meta: { stopped: ['pi-1'] },
			},
		};

		for (const name of EXTERNAL_AGENT_TOOL_NAMES) {
			// preparing
			const prep = renderCard({
				toolName: name,
				phase: 'preparing',
				sessionId: `sess-${name}`,
				block: { name, args: { text: (key: string) => (key === 'task' ? 'Streaming prompt' : undefined) } },
				t: dictTranslate,
				ownerSessionId: `sess-${name}`,
			});
			const prepRow = findDisclosureRow(prep.output);
			assert.equal(prepRow.props.open, false);
			assert.equal(prepRow.props.expandable, true);
			assert.equal(prepRow.props.running, true);
			assert.ok(allText(prep.output).includes('Dispatching ...'), `${name} preparing shimmer text`);

			// start
			const started = renderCard({
				toolName: name,
				phase: 'start',
				sessionId: `sess-${name}`,
				block: { name, argsRaw: JSON.stringify(startArgs[name]), callId: 'c1' },
				t: dictTranslate,
				ownerSessionId: `sess-${name}`,
			});
			const startRow = findDisclosureRow(started.output);
			assert.equal(startRow.props.running, true);
			assert.equal(typeof startRow.props.title, 'string');
			if (name === 'external_agent_start') assert.equal(startRow.props.title, 'External Agent · pi');
			if (name === 'external_agent_compare') assert.equal(startRow.props.title, 'Compare · 3 slots');

			// result (expand to verify body content)
			const settled = renderCard({
				toolName: name,
				phase: 'result',
				sessionId: `sess-${name}`,
				block: { kind: 'tool-result', ...resultBlocks[name] },
				t: dictTranslate,
				ownerSessionId: `sess-${name}`,
			});
			let row = findDisclosureRow(settled.output);
			runtime.current = settled;
			try {
				row.props.onToggle();
			} finally {
				runtime.current = null;
			}
			row = findDisclosureRow(settled.output);
			assert.equal(row.props.open, true);
			const bodyText = allText(settled.output);
			if (name === 'external_agent_compare') {
				assert.ok(bodyText.includes('PI SLOT ANSWER'));
				assert.ok(bodyText.includes('CLAUDE SLOT ANSWER'));
				assert.ok(bodyText.includes('CODEX REFUSED REASON'));
			} else {
				const firstText = (resultBlocks[name]!.content as Array<{ text: string }>)[0]!.text;
				assert.ok(bodyText.includes(firstText), `${name} shows receipt text`);
			}
		}

		// Dedicated start card buttons + live SSE running -> done transition.
		let stopPropagationCalls = 0;
		const openFleetIds: Array<string | undefined> = [];
		const stopTaskIds: string[] = [];
		const cardSession = 'sess-card-buttons';
		const stopHarness = renderCard({
			toolName: 'external_agent_start',
			phase: 'result',
			sessionId: cardSession,
			block: resultBlocks.external_agent_start,
			t: dictTranslate,
			ownerSessionId: cardSession,
			openFleet: (id?: string) => openFleetIds.push(id),
			stopTask: async (taskId: string) => {
				stopTaskIds.push(taskId);
				return { ok: true };
			},
		});
		runtime.current = stopHarness;
		try {
			findDisclosureRow(stopHarness.output).props.onToggle();
		} finally {
			runtime.current = null;
		}
		const clickEvent = {
			stopPropagation() {
				stopPropagationCalls += 1;
			},
		};
		const openBtn = findButton(stopHarness.output, 'Open in Fleet');
		assert.ok(openBtn, 'Open in Fleet button rendered');
		openBtn!.props.onClick(clickEvent);
		assert.deepEqual(openFleetIds, ['pi-1']);
		assert.ok(stopPropagationCalls >= 1);

		const stopBtn = findButton(stopHarness.output, 'Stop');
		assert.ok(stopBtn, 'Stop button rendered for running start task');
		stopBtn!.props.onClick(clickEvent);
		await flushAsync();
		assert.deepEqual(stopTaskIds, ['pi-1']);

		// Push SSE update marking pi-1 done for this session -> Stop button disappears live.
		const esForSession = VmFakeEventSource.instances.find((item) =>
			item.url.includes(encodeURIComponent(cardSession)),
		);
		assert.ok(esForSession, 'card subscribed to session SSE stream');
		esForSession!.emitFrame({
			type: 'update',
			snapshot: {
				revision: 1,
				sessionId: cardSession,
				serverTime: Date.now(),
				tasks: [
					{
						id: 'pi-1',
						ownerId: cardSession,
						agent: 'pi',
						task: 'Fix token refresh',
						cwd: '/tmp',
						mode: 'readonly',
						state: 'done',
						notify: 'steer',
						startedAt: Date.now() - 10_000,
						endedAt: Date.now(),
						quietForMs: 0,
						isolated: false,
						sessionAlive: false,
						steerable: false,
						followUpable: false,
						statusLine: 'done',
						previewText: 'answer',
						answerLength: 6,
						turnCount: 1,
					},
				],
				totals: { active: 0, idle: 0, ended: 1 },
			},
		});
		assert.equal(findButton(stopHarness.output, 'Stop'), undefined, 'Stop disappears once task done in fleet store');

		// Malformed block/meta never crashes render.
		const malformed = renderCard({
			toolName: 'external_agent_status',
			phase: 'result',
			sessionId: 'sess-malformed',
			block: { meta: 'garbage', content: null, error: { name: 'ToolError', code: 'interrupted' }, call: { argsRaw: '{bad' } },
			t: dictTranslate,
			ownerSessionId: 'sess-malformed',
		});
		assert.ok(malformed.output);
		assert.equal(findDisclosureRow(malformed.output).props.title, 'Fleet status');
	} finally {
		for (const harness of harnesses) harness.dispose();
		mock.disposeAll();
		if (previousES === undefined) delete (globalThis as { EventSource?: unknown }).EventSource;
		else (globalThis as { EventSource?: unknown }).EventSource = previousES;
	}
	const cardStreams = VmFakeEventSource.instances.filter((item) => item.closed === false);
	assert.equal(cardStreams.length, 0, 'all card EventSources closed on unmount');
});

function makeFleetTask(id: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		ownerId: 'sess-panel',
		agent: id.startsWith('codex') ? 'codex' : 'pi',
		task: `Task brief for ${id}`,
		cwd: '/Users/dev/work/dsh-external-agent',
		mode: 'write',
		state: 'done',
		notify: 'steer',
		startedAt: Date.now() - 65_000,
		quietForMs: 1000,
		isolated: false,
		sessionAlive: true,
		steerable: false,
		followUpable: true,
		statusLine: 'status line',
		previewText: 'preview output',
		answerLength: 200,
		turnCount: 1,
		...overrides,
	};
}

test('FleetPanel renders live summary, filters, paging, steer/follow-up composer, confirm stop and compare', async () => {
	execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: ROOT, stdio: 'pipe', timeout: 60_000 });
	VmFakeEventSource.instances = [];
	const previousES = (globalThis as { EventSource?: unknown }).EventSource;
	(globalThis as { EventSource?: unknown }).EventSource = VmFakeEventSource;

	const runtime: HarnessRuntime = { current: null };
	const clientExports = loadBundleFromCode(getBuiltClientCode(), runtime);
	const mock = createMockContext();
	clientExports.apply(mock.ctx);

	const panelReg = mock.slotRegs.find((reg) => reg.options.name === 'sidebar.right.pane.tab')!;
	const titleReg = mock.slotRegs.find((reg) => reg.options.name === 'sidebar.right.pane.tab.title')!;

	const posts: Array<Record<string, any>> = [];
	const fakePostAction = async (body: Record<string, any>) => {
		posts.push(body);
		if (body.op === 'status') {
			if (body.taskId === 'pi-1' && body.offset === 0) {
				return { ok: true, page: { text: 'PAGE_ONE|', nextOffset: 9, eof: false } };
			}
			if (body.taskId === 'pi-1' && body.offset === 9) {
				return { ok: true, page: { text: 'PAGE_TWO', nextOffset: 18, eof: true } };
			}
			return { ok: true, text: `FULL_ANSWER_${body.taskId}` };
		}
		return { ok: true, text: 'ok' };
	};

	let panelProps: Record<string, unknown> = {
		...panelReg.options.inject('sess-panel'),
		sessionId: 'sess-panel',
		t: dictTranslate,
		postAction: fakePostAction,
	};
	const harness = new HookHarness(runtime, () => panelReg.component(panelProps));
	const titleHarness = new HookHarness(runtime, () =>
		titleReg.component({ ...titleReg.options.inject('sess-panel'), t: dictTranslate }),
	);

	try {
		runtime.current = harness;
		try {
			harness.rerender();
		} finally {
			runtime.current = null;
		}
		assert.ok(allText(harness.output).includes('Active (0)'));
		assert.ok(allText(harness.output).includes('No active external agents'));

		const panelSource = VmFakeEventSource.instances.find((item) =>
			item.url.includes(`sessionId=${encodeURIComponent('sess-panel')}`),
		);
		assert.ok(panelSource, 'panel opened session SSE stream');

		const tasks = [
			makeFleetTask('pi-1', {
				state: 'running',
				stallKind: 'quiet',
				quietForMs: 130_000,
				model: 'deepseek/deepseek-chat',
				effort: 'high',
				contextTokens: 44_000,
				contextWindow: 200_000,
				isolated: true,
				worktreePath: '/wt/pi-1',
				steerable: true,
				followUpable: false,
				previewText: 'WORKING_PREVIEW_TEXT',
				answerLength: 5000,
				stderrTail: 'stderr warning tail',
				template: 'review',
			}),
			makeFleetTask('pi-2', {
				state: 'done',
				verification: 'npm test passed (exit 0)',
			}),
			makeFleetTask('codex-1', {
				state: 'failed',
				sessionAlive: false,
				steerable: false,
				followUpable: false,
				error: 'CLI exited with code 1',
			}),
		];
		panelSource!.emitFrame({
			type: 'snapshot',
			snapshot: {
				revision: 1,
				sessionId: 'sess-panel',
				serverTime: Date.now(),
				tasks,
				totals: { active: 1, idle: 1, ended: 1, in: 4200, out: 1800, cached: 500, costUsd: 0.0123 },
			},
		});

		const panelText = allText(harness.output);
		assert.ok(panelText.includes('Live'));
		assert.ok(panelText.includes('Active (1)'));
		assert.ok(panelText.includes('All (3)'));
		assert.ok(panelText.includes('Ended (1)'));
		assert.ok(panelText.includes('4.2k'));
		assert.ok(panelText.includes('$0.0123'));
		assert.ok(panelText.includes('CLI-reported'));

		// Active filter shows pi-1 only.
		const activeIds = findAll(
			harness.output,
			(el) => el.type === 'article' && typeof el.props['data-task-id'] === 'string',
		).map((el) => el.props['data-task-id']);
		assert.deepEqual(activeIds, ['pi-1']);
		assert.ok(panelText.includes('stalled: quiet'));
		assert.ok(panelText.includes('quiet 2m'));
		assert.ok(panelText.includes('44k / 200k (22%)'));

		// Switch to All (3).
		const allTab = findAll(harness.output, (el) => el.props['data-filter'] === 'all')[0]!;
		allTab.props.onClick();
		const allIds = findAll(
			harness.output,
			(el) => el.type === 'article' && typeof el.props['data-task-id'] === 'string',
		).map((el) => el.props['data-task-id']);
		assert.deepEqual(allIds, ['pi-1', 'pi-2', 'codex-1']);

		const taskArticle = (taskId: string): ElementNode => {
			const found = findAll(
				harness.output,
				(el) => el.type === 'article' && el.props['data-task-id'] === taskId,
			)[0];
			assert.ok(found, `article for ${taskId} exists`);
			return found!;
		};

		// Expand pi-1 and test paging.
		findButton(taskArticle('pi-1'), 'Details')!.props.onClick();
		assert.ok(allText(taskArticle('pi-1')).includes('WORKING_PREVIEW_TEXT'));
		assert.ok(allText(taskArticle('pi-1')).includes('stderr warning tail'));

		findButton(taskArticle('pi-1'), 'Read from start')!.props.onClick();
		await flushAsync();
		assert.ok(allText(taskArticle('pi-1')).includes('PAGE_ONE|'));
		findButton(taskArticle('pi-1'), 'Next page')!.props.onClick();
		await flushAsync();
		assert.ok(allText(taskArticle('pi-1')).includes('PAGE_ONE|PAGE_TWO'));
		assert.equal(findButton(taskArticle('pi-1'), 'Next page'), undefined, 'EOF hides next page button');

		// Steer composer via button submit; draft clears on success.
		const textarea1 = findAll(taskArticle('pi-1'), (el) => el.type === 'textarea')[0]!;
		assert.equal(textarea1.props.placeholder, 'Steer message…');
		textarea1.props.onChange({ target: { value: 'Focus on error handling' } });
		const send1 = findButton(taskArticle('pi-1'), 'Send')!;
		assert.equal(Boolean(send1.props.disabled), false);
		send1.props.onClick();
		await flushAsync();
		assert.ok(posts.some((p) => p.op === 'steer' && p.taskId === 'pi-1' && p.text === 'Focus on error handling' && p.sessionId === 'sess-panel'));
		assert.equal(findAll(taskArticle('pi-1'), (el) => el.type === 'textarea')[0]!.props.value, '');

		// Follow-up composer via Enter (without shift) on pi-2.
		findButton(taskArticle('pi-2'), 'Details')!.props.onClick();
		assert.ok(allText(taskArticle('pi-2')).includes('npm test passed (exit 0)'));
		const textarea2 = findAll(taskArticle('pi-2'), (el) => el.type === 'textarea')[0]!;
		assert.equal(textarea2.props.placeholder, 'Follow-up prompt…');
		textarea2.props.onChange({ target: { value: 'Write follow-up tests' } });
		let prevented = false;
		findAll(taskArticle('pi-2'), (el) => el.type === 'textarea')[0]!.props.onKeyDown({
			key: 'Enter',
			shiftKey: false,
			preventDefault() {
				prevented = true;
			},
			nativeEvent: { isComposing: false },
		});
		assert.equal(prevented, true);
		await flushAsync();
		assert.ok(posts.some((p) => p.op === 'followUp' && p.taskId === 'pi-2' && p.text === 'Write follow-up tests'));

		// Two-click stop confirmation on pi-1.
		const stopCountBefore = posts.filter((p) => p.op === 'stop').length;
		findButton(taskArticle('pi-1'), 'Stop')!.props.onClick({ stopPropagation() {} });
		assert.equal(posts.filter((p) => p.op === 'stop').length, stopCountBefore, 'first click only arms confirm');
		const confirmBtn = findButton(taskArticle('pi-1'), 'Confirm stop?');
		assert.ok(confirmBtn, 'Confirm stop? label appears');
		confirmBtn!.props.onClick({ stopPropagation() {} });
		await flushAsync();
		assert.ok(posts.some((p) => p.op === 'stop' && p.taskId === 'pi-1'));

		// Close idle session on pi-2.
		findButton(taskArticle('pi-2'), 'Close session')!.props.onClick();
		await flushAsync();
		assert.ok(posts.some((p) => p.op === 'close' && p.taskId === 'pi-2'));

		// Client-side compare strip over status op.
		findAll(harness.output, (el) => el.props['data-compare-toggle'] === '1')[0]!.props.onClick();
		const checkbox1 = findAll(taskArticle('pi-1'), (el) => el.type === 'input')[0]!;
		const checkbox2 = findAll(taskArticle('pi-2'), (el) => el.type === 'input')[0]!;
		checkbox1.props.onChange();
		checkbox2.props.onChange();
		const compareBtn = findButton(harness.output, 'Compare selected');
		assert.ok(compareBtn);
		compareBtn!.props.onClick();
		await flushAsync();
		const strip = findAll(harness.output, (el) => el.props['data-compare-results'] === '1')[0];
		assert.ok(strip, 'compare strip rendered');
		assert.ok(allText(strip).includes('FULL_ANSWER_pi-1'));
		assert.ok(allText(strip).includes('FULL_ANSWER_pi-2'));

		// Live tab title reflects running count from the same store.
		runtime.current = titleHarness;
		try {
			titleHarness.rerender();
		} finally {
			runtime.current = null;
		}
		assert.ok(allText(titleHarness.output).includes('External agents · 1'));

		// Cross-surface bridge: card's injected openFleet focuses task in shared store and opens sidebar.
		const startCardReg = mock.slotRegs.find(
			(reg) => reg.options.name === 'tool.call.toolview' && reg.options.key === 'external_agent_start',
		)!;
		const cardOpenFleet = (startCardReg.options.inject('sess-panel') as { openFleet: (id?: string) => void })
			.openFleet;
		cardOpenFleet('codex-1');
		assert.ok(mock.openedTabs.includes('external-agents'));
		const activeTabAfterFocus = findAll(
			harness.output,
			(el) => el.props['data-filter'] === 'all',
		)[0]!;
		assert.equal(activeTabAfterFocus.props['data-active'], 'true', 'focus switches away from hiding filter');
		const focusedArticle = findAll(
			harness.output,
			(el) => el.type === 'article' && el.props['data-task-id'] === 'codex-1',
		)[0]!;
		assert.equal(focusedArticle.props['data-focused'], 'true');
		assert.ok(allText(focusedArticle).includes('CLI exited with code 1'));
	} finally {
		titleHarness.dispose();
		harness.dispose();
		mock.disposeAll();
		if (previousES === undefined) delete (globalThis as { EventSource?: unknown }).EventSource;
		else (globalThis as { EventSource?: unknown }).EventSource = previousES;
	}
	assert.equal(
		VmFakeEventSource.instances.filter((item) => !item.closed).length,
		0,
		'all panel EventSources closed on unmount',
	);
});

test('client manifest declares command/session-panel inject peers and meter track has visible border background', () => {
	const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
		dsh: { client: { inject: string[] } };
	};
	for (const required of [
		'@deepseek-ai/dsh-client-ui-renderer',
		'@deepseek-ai/dsh-client-locale',
		'@deepseek-ai/dsh-client-ui-tool',
		'@deepseek-ai/dsh-client-ui-sidebar-right',
		'@deepseek-ai/dsh-client-ui-commands',
		'@deepseek-ai/dsh-client-ui-session-panel',
	]) {
		assert.ok(pkg.dsh.client.inject.includes(required), `missing dsh.client.inject entry ${required}`);
	}
	const meterRule = cssText.match(/\.ea-meter\s*\{[^}]*\}/)?.[0] ?? '';
	assert.ok(meterRule.includes('var(--dsw-alias-border-l2'), 'meter track uses a visible border token instead of a white surface layer');
	assert.ok(!meterRule.includes('--dsw-alias-bg-layer-3'), 'meter track must not blend into surface bg-layer-3');
});
