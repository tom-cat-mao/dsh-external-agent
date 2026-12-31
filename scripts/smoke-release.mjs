#!/usr/bin/env node
/**
 * Offline smoke test for the staged prebuilt dsh package (`dist-dsh-plugin/`).
 * Verifies staged layout/manifest, host bundle `apply` against a mock Cordis context
 * (tools, skill, commands, guidance, HTTP/SSE routes, child recursion guard), client
 * bundle `__ModuleLoader__` module table + mock mount in `node:vm`, `npm pack` tarball
 * layout, and optionally a real `dsh` offline boot (with isolated DSH_HOME).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultRepoRoot as stageDefaultRoot, stagePackage, BUILTIN_TEMPLATE_NAMES } from "./stage-package.mjs";

export const defaultRepoRoot = stageDefaultRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const TOOL_NAMES = [
	"external_agent_start",
	"external_agent_status",
	"external_agent_wait",
	"external_agent_compare",
	"external_agent_steer",
	"external_agent_follow_up",
	"external_agent_stop",
];

export const PLATFORM_MODULES = [
	"react",
	"react/jsx-runtime",
	"react-dom",
	"react-dom/client",
	"@deepseek-ai/cordis",
	"cordis",
	"zod",
	"@tanstack/react-virtual",
	"@deepseek-ai/dsh-client-store",
	"@deepseek-ai/dsh-client-ui-slots",
	"@deepseek-ai/dsh-client-ui-primitives",
	"@deepseek-ai/dsh-client-ui-dockkit",
];

const REQUIRED_STAGED_FILES = [
	"package.json",
	"cordis.patch.yml",
	"lib/index.js",
	"lib/client.js",
	"skills/external-agent/SKILL.md",
	"hooks/codebuddy-readonly.js",
	"locale/en.json",
	"locale/zh.json",
	"assets/icon.svg",
	"README.md",
	"README.zh-CN.md",
	"LICENSE",
	...BUILTIN_TEMPLATE_NAMES.map((name) => `templates/${name}.md`),
];

function walkFiles(dir, base = dir, out = []) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules") continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(full, base, out);
		else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
	}
	return out.sort();
}

function loadOptionalDep(name, rootDir) {
	for (const anchor of [path.join(rootDir, "package.json"), import.meta.url]) {
		try {
			return createRequire(anchor)(name);
		} catch {
			// try next anchor
		}
	}
	return null;
}

/** Pure staged layout and manifest contract check. Exported for unit tests. */
export function checkStagedManifest(stagedDir, { rootDir = defaultRepoRoot } = {}) {
	const dir = path.resolve(stagedDir);
	assert.ok(fs.existsSync(dir) && fs.statSync(dir).isDirectory(), `staged directory does not exist: ${dir}`);
	for (const rel of REQUIRED_STAGED_FILES) {
		const full = path.join(dir, rel);
		assert.ok(fs.existsSync(full) && fs.statSync(full).isFile(), `missing required staged file: ${rel}`);
		assert.ok(fs.statSync(full).size > 0, `empty required staged file: ${rel}`);
	}
	const files = walkFiles(dir);
	const tsFiles = files.filter((f) => /\.(?:ts|tsx|mts|cts)$/.test(f));
	assert.deepEqual(tsFiles, [], `staged package must not contain TypeScript files: ${tsFiles.join(", ")}`);
	for (const forbiddenDir of ["src", "test", "tests", "docs"]) {
		assert.ok(!fs.existsSync(path.join(dir, forbiddenDir)), `staged package must not contain ${forbiddenDir}/`);
	}
	return assertManifestShape(dir, rootDir);
}

function assertManifestShape(dir, rootDir) {
	const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
	for (const key of ["scripts", "dependencies", "devDependencies", "optionalDependencies"]) {
		assert.ok(!(key in pkg), `staged package.json must not contain ${key}`);
	}
	assert.ok(!("types" in pkg) || !String(pkg.types).endsWith(".ts"), "staged package.json must not point to .ts types");
	assert.equal(pkg.type, "module");
	assert.equal(pkg.main, "./lib/index.js");
	assert.equal(pkg.exports?.["./client"], "./lib/client.js");
	assert.equal(pkg.exports?.["."], "./lib/index.js");
	assert.ok(pkg.dsh?.bundle && typeof pkg.dsh.bundle.patch === "string", "dsh.bundle.patch missing");
	assert.equal(pkg.dsh.bundle.patch, "./cordis.patch.yml");
	assert.equal(pkg.dsh?.client?.platform, "web");

	assert.ok(pkg.engines && typeof pkg.engines.dsh === "string" && pkg.engines.dsh.trim().length > 0, "engines.dsh missing");
	const semver = loadOptionalDep("semver", rootDir);
	if (semver) {
		assert.ok(
			semver.satisfies("0.4.0-rc.2", pkg.engines.dsh, { includePrerelease: true }),
			`engines.dsh ${pkg.engines.dsh} does not satisfy 0.4.0-rc.2 with includePrerelease`,
		);
	} else {
		assert.ok(pkg.engines.dsh.includes("0.4.0-rc.2") && pkg.engines.dsh.includes("<0.5.0"), `unexpected engines.dsh range: ${pkg.engines.dsh}`);
	}

	const peers = pkg.peerDependencies;
	assert.ok(peers && typeof peers === "object" && Object.keys(peers).length > 0, "peerDependencies must be non-empty");
	for (const [name, range] of Object.entries(peers)) {
		assert.ok(name.startsWith("@deepseek-ai/"), `unexpected non-@deepseek-ai peer dependency: ${name}`);
		assert.equal(range, "*", `peerDependency ${name} must use "*" range`);
	}
	assert.ok(peers["@deepseek-ai/cordis"], "peerDependencies must include @deepseek-ai/cordis");

	const yaml = loadOptionalDep("yaml", rootDir);
	assert.ok(yaml && typeof yaml.parse === "function", "yaml package is required for smoke (run from repo root with npm ci)");
	const patchDoc = yaml.parse(fs.readFileSync(path.join(dir, "cordis.patch.yml"), "utf8"));
	assert.ok(Array.isArray(patchDoc), "cordis.patch.yml must be a top-level YAML list");
	const hasRow = patchDoc.some(
		(item) => Array.isArray(item?.insert) && item.insert.some((row) => row?.id === "external-agent" && row?.name === "dsh-external-agent"),
	);
	assert.ok(hasRow, "cordis.patch.yml must insert row id=external-agent with name=dsh-external-agent");

	return { packageJson: pkg, files: walkFiles(dir) };
}

function collectDisposer(value, bucket) {
	if (typeof value === "function") bucket.push(value);
	else if (value && typeof value !== "string" && typeof value[Symbol.iterator] === "function") {
		for (const item of value) collectDisposer(item, bucket);
	}
	else if (value && typeof value.dispose === "function") bucket.push(() => value.dispose());
	else if (value && typeof value.then === "function") bucket.push(async () => {
		const resolved = await value;
		if (typeof resolved === "function") await resolved();
	});
}

function runGenerators(value, disposers) {
	if (value && typeof value.next === "function") {
		let step = value.next();
		while (!step.done) {
			collectDisposer(step.value, disposers);
			step = value.next();
		}
		return step.value;
	}
	return value;
}

function makeMockHostContext(rootDir) {
	const records = {
		toolsRegistered: [],
		toolsIncluded: [],
		promptSections: [],
		skillsRegistered: [],
		commandsRegistered: [],
		httpRoutes: [],
		disposers: [],
		events: [],
		effectsRun: 0,
	};

	const fakeConnection = {
		fetch: {
			register(route) {
				records.httpRoutes.push(route);
				const dispose = async () => {};
				records.disposers.push(dispose);
				return dispose;
			},
		},
		rpc: {
			handle() { return async () => {}; },
			intercept() { return async () => {}; },
		},
	};

	const ctx = {
		tools: {
			register(def) {
				records.toolsRegistered.push(def);
				const dispose = () => {};
				records.disposers.push(dispose);
				return dispose;
			},
			include(source) {
				records.toolsIncluded.push(source);
				const dispose = () => {};
				records.disposers.push(dispose);
				return dispose;
			},
			restrict() { return () => {}; },
			getAll: () => collectOfferedTools(records),
			get: (name) => collectOfferedTools(records).find((t) => t?.name === name),
		},
		systemPrompt: {
			section(def) {
				records.promptSections.push(def);
				const dispose = () => {};
				records.disposers.push(dispose);
				return dispose;
			},
			getSectionOrder: () => 2800,
		},
		skills: {
			register(def) {
				records.skillsRegistered.push(def);
				const dispose = () => {};
				records.disposers.push(dispose);
				return dispose;
			},
		},
		commands: {
			register(def) {
				records.commandsRegistered.push(def);
				const dispose = () => {};
				records.disposers.push(dispose);
				return dispose;
			},
		},
		agents: {
			get: () => undefined,
			list: () => [],
		},
		workingDirectory: {
			get: () => rootDir,
		},
		sessions: {
			get: () => undefined,
			list: () => [],
		},
		connection: fakeConnection,
		on(event, handler) {
			records.events.push({ event, handler });
			return () => {};
		},
		effect(fn) {
			records.effectsRun += 1;
			const result = runGenerators(fn(), records.disposers);
			if (typeof result === "function" || (result && (typeof result.dispose === "function" || typeof result.then === "function"))) {
				collectDisposer(result, records.disposers);
			}
			return () => {};
		},
		get(name) {
			if (name === "connection") return fakeConnection;
			if (name === "tools") return ctx.tools;
			if (name === "systemPrompt") return ctx.systemPrompt;
			if (name === "skills") return ctx.skills;
			if (name === "commands") return ctx.commands;
			if (name === "workingDirectory") return ctx.workingDirectory;
			if (name === "agents") return ctx.agents;
			return undefined;
		},
		inject(deps, cb) {
			const names = Array.isArray(deps) ? deps : Object.keys(deps ?? {});
			if (!names.includes("connection")) return () => {};
			const subCtx = {
				...ctx,
				connection: fakeConnection,
				get(name) { return name === "connection" ? fakeConnection : ctx.get(name); },
			};
			const out = cb(subCtx);
			collectDisposer(out, records.disposers);
			return () => {};
		},
		logger: { info() {}, warn() {}, error() {}, debug() {}, trace() {} },
	};
	return { ctx, records };
}

function collectOfferedTools(records) {
	const byName = new Map();
	for (const def of records.toolsRegistered) {
		if (def?.name) byName.set(def.name, def);
	}
	for (const source of records.toolsIncluded) {
		try {
			const list = typeof source?.getAll === "function" ? source.getAll() : [];
			if (Array.isArray(list)) {
				for (const def of list) if (def?.name) byName.set(def.name, def);
			}
		} catch {
			// Some registries require a scope key on getAll; also probe without args failed above.
		}
	}
	return [...byName.values()];
}

async function drainDisposers(disposers) {
	const list = [...disposers].reverse();
	for (const dispose of list) {
		try {
			await dispose();
		} catch (err) {
			throw new Error(`disposer threw during teardown: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
}

async function resolveConfigValue(mod) {
	const Config = mod.Config;
	if (Config && Config["~standard"] && typeof Config["~standard"].validate === "function") {
		const result = await Config["~standard"].validate({});
		if (result && Array.isArray(result.issues) && result.issues.length > 0) {
			throw new Error(`Config Standard Schema validation failed on {}: ${JSON.stringify(result.issues).slice(0, 400)}`);
		}
		if (result && "value" in result && result.value !== undefined) return result.value;
	}
	return { lazyTools: true };
}

function sectionTextOf(section) {
	if (!section) return "";
	if (typeof section.text === "string") return section.text;
	if (typeof section.text === "function") {
		try {
			return String(section.text({}));
		} catch {
			return "";
		}
	}
	return "";
}

function findRoute(routes, suffix) {
	const exact = routes.filter((r) => String(r?.path ?? "").endsWith(suffix));
	if (exact.length > 0) return exact[0];
	return routes.find((r) => String(r?.path ?? "").includes(suffix));
}

function routeRequestUrl(route, search = "") {
	const raw = String(route.path || "/");
	const withPrefix = raw.startsWith("/api/") ? raw : raw.startsWith("/") ? `/api${raw}` : `/api/${raw}`;
	return `http://smoke.local${withPrefix}${search}`;
}

async function runHttpSmoke(httpRoutes) {
	const actionRoute = findRoute(httpRoutes, "external-agent/action");
	const stateRoute = findRoute(httpRoutes, "external-agent/state");
	const eventsRoute = findRoute(httpRoutes, "external-agent/events");
	assert.ok(actionRoute, "HTTP route for external-agent action not mounted");
	assert.ok(stateRoute, "HTTP route for external-agent state not mounted");
	assert.ok(eventsRoute, "HTTP route for external-agent events not mounted");
	assert.equal(typeof actionRoute.fetch, "function", "route must expose fetch(request)");
	assert.equal(typeof stateRoute.fetch, "function");
	assert.equal(typeof eventsRoute.fetch, "function");

	const badJson = await actionRoute.fetch(
		new Request(routeRequestUrl(actionRoute), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{not-valid-json",
		}),
	);
	assert.equal(badJson.status, 400, `POST invalid JSON to action must return 400, got ${badJson.status}`);

	const stateRes = await stateRoute.fetch(new Request(routeRequestUrl(stateRoute, "?sessionId=smoke-test"), { method: "GET" }));
	assert.equal(stateRes.status, 200, `GET state must return 200, got ${stateRes.status}`);
	const stateJson = await stateRes.json();
	assert.ok(stateJson && Array.isArray(stateJson.tasks), `state response must carry tasks array: ${JSON.stringify(stateJson).slice(0, 200)}`);

	const sseRes = await eventsRoute.fetch(new Request(routeRequestUrl(eventsRoute, "?sessionId=smoke-test"), { method: "GET" }));
	assert.equal(sseRes.status, 200, `GET events must return 200, got ${sseRes.status}`);
	const contentType = String(sseRes.headers.get("content-type") ?? "");
	assert.ok(contentType.startsWith("text/event-stream"), `SSE content-type must start with text/event-stream, got ${contentType}`);
	assert.ok(sseRes.body, "SSE response must have a readable body stream");
	const reader = sseRes.body.getReader();
	const decoder = new TextDecoder();
	let received = "";
	let timer;
	try {
		const deadline = Date.now() + 3000;
		while (Date.now() < deadline && !received.includes("snapshot")) {
			const remaining = Math.max(1, deadline - Date.now());
			const result = await Promise.race([
				reader.read(),
				new Promise((_, reject) => {
					timer = setTimeout(() => reject(new Error("SSE first snapshot timed out")), Math.min(2000, remaining));
				}),
			]).finally(() => clearTimeout(timer));
			if (result.done) break;
			received += decoder.decode(result.value, { stream: true });
		}
	} finally {
		clearTimeout(timer);
		try {
			await reader.cancel();
		} catch {
			// cancel on an already closed stream is harmless
		}
	}
	assert.ok(received.includes("snapshot"), `SSE initial stream did not contain snapshot: ${received.slice(0, 200)}`);
}

function makeFakeAgent(rootDir) {
	return {
		id: "smoke-owner",
		session: { id: "smoke-owner", header: { cwd: rootDir } },
	};
}

export async function checkHostBundle(stagedDir, { rootDir = defaultRepoRoot } = {}) {
	const libIndexPath = path.join(path.resolve(stagedDir), "lib", "index.js");
	const mod = await import(`${pathToFileURL(libIndexPath).href}?smoke=${Date.now()}`);
	assert.equal(typeof mod.apply, "function", "host bundle must export named apply");
	assert.equal(mod.name, "dsh-external-agent", "host bundle named export `name` must be dsh-external-agent");
	assert.ok(Array.isArray(mod.inject), "host bundle must export named inject array");
	assert.ok(mod.Config, "host bundle must export Config schema");
	assert.ok(!("default" in mod), "host bundle must use named exports only (no default export)");
	assert.ok(mod.inject.includes("tools"), "host `inject` must include tools");

	const config = await resolveConfigValue(mod);
	const { ctx, records } = makeMockHostContext(path.resolve(rootDir));
	const resolvedConfig = config ?? { lazyTools: true };
	try {
		await mod.apply(ctx, resolvedConfig);

		const offered = collectOfferedTools(records);
		const offeredNames = offered.map((t) => t.name).sort();
		for (const name of TOOL_NAMES) {
			assert.ok(offeredNames.includes(name), `expected model tool ${name} offered; got ${offeredNames.join(", ")}`);
		}
		for (const name of offeredNames) {
			assert.ok(name.startsWith("external_agent_"), `unexpected non-external_agent_ tool leaked: ${name}`);
		}

		const skill = records.skillsRegistered.find((s) => s?.name === "external-agent");
		assert.ok(skill, "ctx.skills.register must be called with skill external-agent");
		assert.ok(typeof skill.content === "string" && skill.content.trim().length > 0, "skill content must be non-empty");
		assert.ok(!skill.content.trimStart().startsWith("---"), "skill content must strip frontmatter");
		assert.equal(skill.resourceBase?.kind, "directory", "skill resourceBase.kind must be directory");
		assert.equal(
			path.resolve(String(skill.resourceBase.path)),
			path.resolve(stagedDir, "skills", "external-agent"),
			"skill resourceBase directory must resolve to staged skills/external-agent",
		);
		assert.ok(fs.existsSync(path.join(skill.resourceBase.path, "SKILL.md")), "resourceBase/SKILL.md must exist on disk");

		const commandNames = records.commandsRegistered.map((c) => c?.name);
		assert.ok(commandNames.includes("external-agents"), `commands must include external-agents (got ${commandNames.join(", ")})`);
		assert.ok(commandNames.includes("external-agent-stats"), `commands must include external-agent-stats (got ${commandNames.join(", ")})`);

		assert.ok(records.promptSections.length > 0, "ctx.systemPrompt.section must be called at least once");
		const promptOk = records.promptSections.some(
			(s) => String(s?.name ?? "").includes("external-agent") || sectionTextOf(s).trim().length > 0,
		);
		assert.ok(promptOk, "prompt guidance section must carry external-agent name or non-empty text");

		await runHttpSmoke(records.httpRoutes);

		const fakeAgent = makeFakeAgent(path.resolve(rootDir));
		const statsCmd = records.commandsRegistered.find((c) => c.name === "external-agent-stats");
		const statsResult = await statsCmd.handler({
			commandId: "smoke-stats",
			agent: fakeAgent,
			rawInput: "",
			attachments: [],
			signal: new AbortController().signal,
		});
		assert.ok(statsResult && statsResult.kind === "success" && typeof statsResult.text === "string", "external-agent-stats must return { kind: 'success', text: string }");

		const fleetCmd = records.commandsRegistered.find((c) => c.name === "external-agents");
		const fleetResult = await fleetCmd.handler({
			commandId: "smoke-fleet",
			agent: fakeAgent,
			rawInput: " list",
			attachments: [],
			signal: new AbortController().signal,
		});
		assert.ok(fleetResult && (fleetResult.kind === "success" || fleetResult.kind === "error") && typeof fleetResult.text === "string", "external-agents list must return a CommandResult");
	} finally {
		await drainDisposers(records.disposers);
	}

	const childRecords = makeMockHostContext(path.resolve(rootDir));
	const prevChildEnv = process.env.DSH_EXTERNAL_AGENT_CHILD;
	process.env.DSH_EXTERNAL_AGENT_CHILD = "1";
	try {
		await mod.apply(childRecords.ctx, resolvedConfig);
	} finally {
		if (prevChildEnv === undefined) delete process.env.DSH_EXTERNAL_AGENT_CHILD;
		else process.env.DSH_EXTERNAL_AGENT_CHILD = prevChildEnv;
	}
	assert.equal(childRecords.records.toolsRegistered.length, 0, "child guard must skip tools.register");
	assert.equal(childRecords.records.toolsIncluded.length, 0, "child guard must skip tools.include");
	assert.equal(childRecords.records.commandsRegistered.length, 0, "child guard must skip commands.register");
	assert.equal(childRecords.records.skillsRegistered.length, 0, "child guard must skip skills.register");
	assert.equal(childRecords.records.promptSections.length, 0);

	return {
		tools: TOOL_NAMES.length,
		commands: records.commandsRegistered.map((c) => c.name),
		skills: records.skillsRegistered.map((s) => s.name),
		promptSections: records.promptSections.map((s) => s.name),
		httpRoutes: records.httpRoutes.map((r) => r.path),
	};
}

function makeDocStub(onStyle) {
	const makeEl = (tag) => ({
		tagName: String(tag || "div").toUpperCase(),
		nodeName: String(tag || "div").toUpperCase(),
		textContent: "",
		innerHTML: "",
		className: "",
		style: {},
		attrs: {},
		children: [],
		parentNode: null,
		setAttribute(k, v) { this.attrs[k] = String(v); },
		getAttribute(k) { return this.attrs[k] ?? null; },
		removeAttribute(k) { delete this.attrs[k]; },
		appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
		removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; },
		remove() {
			if (this.parentNode && typeof this.parentNode.removeChild === "function") this.parentNode.removeChild(this);
			this.parentNode = null;
		},
		addEventListener() {},
		removeEventListener() {},
		querySelector: () => null,
		querySelectorAll: () => [],
		classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
		getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 }),
	});
	const head = makeEl("head");
	const body = makeEl("body");
	const doc = {
		head,
		body,
		documentElement: makeEl("html"),
		createElement(tag) {
			const el = makeEl(tag);
			if (tag === "style") onStyle(el);
			return el;
		},
		createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
		createDocumentFragment() { return makeEl("fragment"); },
		querySelector: () => null,
		querySelectorAll: () => [],
		getElementById: () => null,
		addEventListener() {},
		removeEventListener() {},
	};
	return doc;
}

function makeClientRequireMock() {
	const reactStub = {
		useState: (init) => [typeof init === "function" ? init() : init, () => {}],
		useEffect: () => {},
		useLayoutEffect: () => {},
		useMemo: (fn) => fn(),
		useCallback: (fn) => fn,
		useRef: (v) => ({ current: v }),
		useSyncExternalStore: (_sub, getSnapshot) => getSnapshot(),
		useId: () => "smoke-id",
		createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
		Fragment: "Fragment",
		memo: (fn) => fn,
	};
	const jsxRuntime = {
		jsx: (type, props) => ({ type, props }),
		jsxs: (type, props) => ({ type, props }),
		jsxDEV: (type, props) => ({ type, props }),
		Fragment: "Fragment",
	};
	const componentStub = function StubComponent() { return null; };
	const uiPrimitives = new Proxy(
		{ __esModule: true, default: {} },
		{
			get(target, prop) {
				if (prop === "then") return undefined;
				if (prop in target) return target[prop];
				return componentStub;
			},
			has() { return true; },
		},
	);
	const table = {
		react: reactStub,
		"react/jsx-runtime": jsxRuntime,
		"react-dom": { createPortal: (node) => node },
		"react-dom/client": { createRoot: () => ({ render() {}, unmount() {} }) },
		"@deepseek-ai/cordis": {},
		cordis: {},
		zod: {},
		"@tanstack/react-virtual": {},
		"@deepseek-ai/dsh-client-store": {},
		"@deepseek-ai/dsh-client-ui-slots": {},
		"@deepseek-ai/dsh-client-ui-primitives": uiPrimitives,
		"@deepseek-ai/dsh-client-ui-dockkit": {},
	};
	return (spec) => {
		if (!PLATFORM_MODULES.includes(spec)) {
			throw new Error(`client bundle required specifier outside PLATFORM_MODULES: ${JSON.stringify(spec)}`);
		}
		return table[spec] ?? {};
	};
}

export function checkClientBundle(stagedDir) {
	const clientPath = path.join(stagedDir, "lib", "client.js");
	const code = fs.readFileSync(clientPath, "utf8");
	assert.ok(!/node:(?:child_process|fs|net|http|https)/.test(code), "client bundle must not reference node host modules");

	let captured = null;
	const cleanups = [];
	const styles = [];
	const doc = makeDocStub((el) => styles.push(el));
	const fetchStub = async () =>
		new Response(JSON.stringify({ revision: 1, sessionId: "", serverTime: Date.now(), tasks: [], totals: { active: 0, idle: 0, ended: 0 } }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	const sandbox = {
		console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		queueMicrotask,
		Promise,
		URL,
		TextEncoder,
		TextDecoder,
		AbortController,
		Response,
		Request,
		Headers,
		Event,
		EventTarget,
		document: doc,
		HTMLElement: function HTMLElement() {},
		Element: function Element() {},
		Node: function Node() {},
		EventSource: class FakeEventSource {
			constructor(url) { this.url = url; this.readyState = 0; }
			addEventListener() {}
			removeEventListener() {}
			close() { this.readyState = 2; }
		},
		fetch: fetchStub,
		__ModuleLoader__: { load(reg) { captured = reg; } },
		navigator: { language: "en-US", platform: "smoke" },
		location: { href: "http://smoke.local/", origin: "http://smoke.local", pathname: "/" },
	};
	sandbox.addEventListener = () => {};
	sandbox.removeEventListener = () => {};
	sandbox.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	sandbox.window = sandbox;
	sandbox.self = sandbox;
	sandbox.globalThis = sandbox;

	vm.runInNewContext(code, sandbox, { filename: pathToFileURL(clientPath).href });
	assert.ok(captured, "lib/client.js must call window.__ModuleLoader__.load(...)");
	assert.equal(captured.id, "dsh-external-agent", `client module id must be dsh-external-agent, got ${captured.id}`);
	assert.equal(typeof captured.factory, "function", "client module must register a factory function");

	const mockRequire = makeClientRequireMock();
	const exportsObj = captured.factory(mockRequire);
	assert.ok(exportsObj && typeof exportsObj.apply === "function", "client factory must return exports with apply");

	const records = {
		slotsRegistered: [],
		slotsInjected: [],
		sidebarTabs: [],
		localeRegistered: [],
		commandUiRegistered: [],
		commandUiDecorated: [],
		openTabCalls: [],
	};
	const localeT = (key) => String(key);
	const ctx = {
		locale: {
			register(ns, dict) {
				records.localeRegistered.push({ ns, dict });
				return () => {};
			},
			bind() { return localeT; },
			getSnapshot: () => ({ revision: 1 }),
		},
		sessionPanelActivities: {
			register(def) {
				records.activityRegistered = records.activityRegistered ?? [];
				records.activityRegistered.push(def);
				return () => {};
			},
		},
		slots: {
			register(opts, component) {
				records.slotsRegistered.push({ opts, component });
				return () => {};
			},
			inject(slotName, cb) {
				records.slotsInjected.push(slotName);
				const out = cb();
				collectDisposer(out, cleanups);
				return () => {};
			},
		},
		sidebarRightTabs: {
			register(def) {
				records.sidebarTabs.push(def);
				return () => {};
			},
		},
		sidebarRight: {
			openTab(...args) { records.openTabCalls.push(args); },
			close() {},
		},
		commandUi: {
			register(contribution) {
				records.commandUiRegistered.push(contribution);
				return () => {};
			},
			decorate(decoration) {
				records.commandUiDecorated.push(decoration);
				return () => {};
			},
			dismiss() {},
			popupFor: () => ({ dismiss() {} }),
		},
		sessions: { list: () => [], get: () => undefined },
		on() { return () => {}; },
		effect(fn) {
			const result = runGenerators(fn(), cleanups);
			if (typeof result === "function" || (result && (typeof result.dispose === "function" || typeof result.then === "function"))) {
				collectDisposer(result, cleanups);
			}
			return () => {};
		},
		get(name) {
			if (name === "locale") return ctx.locale;
			if (name === "slots") return ctx.slots;
			if (name === "commandUi") return ctx.commandUi;
			if (name === "sidebarRight") return ctx.sidebarRight;
			if (name === "sidebarRightTabs") return ctx.sidebarRightTabs;
			if (name === "sessionPanelActivities") return ctx.sessionPanelActivities;
			return undefined;
		},
		inject(deps, cb) {
			const names = Array.isArray(deps) ? deps : Object.keys(deps ?? {});
			const supported = new Set(["commandUi", "sidebarRight", "sidebarRightTabs", "sessionPanelActivities"]);
			if (!names.every((n) => supported.has(n))) return () => {};
			const sub = {
				...ctx,
				commandUi: ctx.commandUi,
			};
			const out = cb(sub);
			collectDisposer(out, cleanups);
			return () => {};
		},
		logger: { info() {}, warn() {}, error() {}, debug() {} },
	};

	return Promise.resolve()
		.then(() => exportsObj.apply(ctx))
		.then(async () => {
			for (const toolName of TOOL_NAMES) {
				const found = records.slotsRegistered.some(
					({ opts }) => opts?.name === "tool.call.toolview" && opts?.key === toolName,
				);
				assert.ok(found, `client must register tool.call.toolview for ${toolName}`);
			}
			const tabSlot = records.slotsRegistered.some(
				({ opts }) => opts?.name === "sidebar.right.pane.tab" && opts?.key === "external-agents",
			);
			assert.ok(tabSlot, "client must register sidebar.right.pane.tab with key external-agents");
			const tabDef = records.sidebarTabs.some((d) => d?.id === "external-agents" || d?.kind === "external-agents");
			assert.ok(tabDef, "client must call sidebarRightTabs.register for external-agents");

			return {
				toolCards: TOOL_NAMES.length,
				sidebarTabs: records.sidebarTabs.map((d) => d.id),
				commandUi: records.commandUiRegistered.map((c) => c.name),
				styleElements: styles.length,
			};
		})
		.finally(async () => {
			await drainDisposers(cleanups);
		});
}

export async function checkPackedTarball(stagedDir, { scratch, rootDir = defaultRepoRoot } = {}) {
	const packDir = path.join(scratch, "pack");
	const extractDir = path.join(scratch, "pack-extract");
	fs.mkdirSync(packDir, { recursive: true });
	fs.mkdirSync(extractDir, { recursive: true });

	const rawJson = execFileSync("npm", ["pack", path.resolve(stagedDir), "--pack-destination", packDir, "--json"], {
		cwd: rootDir,
		env: { ...process.env },
		encoding: "utf8",
		timeout: 60_000,
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 16 * 1024 * 1024,
	});
	let filename;
	try {
		const parsed = JSON.parse(rawJson);
		const entry = Array.isArray(parsed) ? parsed[0] : parsed;
		filename = entry && typeof entry.filename === "string" ? entry.filename : undefined;
	} catch {
		// fall back to scanning the pack destination below
	}
	let tgzPath = filename ? path.join(packDir, path.basename(filename)) : undefined;
	if (!tgzPath || !fs.existsSync(tgzPath)) {
		const found = fs.readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
		assert.equal(found.length, 1, `expected exactly one .tgz in ${packDir}, got ${found.join(", ")}`);
		tgzPath = path.join(packDir, found[0]);
	}
	execFileSync("tar", ["-xzf", tgzPath, "-C", extractDir], { env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
	const rootNodeModules = path.join(rootDir, "node_modules");
	if (fs.existsSync(rootNodeModules)) {
		fs.symlinkSync(rootNodeModules, path.join(extractDir, "node_modules"), "dir");
	}

	const packageRoot = path.join(extractDir, "package");
	assert.ok(fs.existsSync(packageRoot), "npm tarball must contain top-level package/ directory");
	const requiredPacked = [
		"package.json",
		"lib/index.js",
		"lib/client.js",
		"cordis.patch.yml",
		"skills/external-agent/SKILL.md",
		...BUILTIN_TEMPLATE_NAMES.map((n) => `templates/${n}.md`),
		"hooks/codebuddy-readonly.js",
		"locale/en.json",
		"locale/zh.json",
		"assets/icon.svg",
		"README.md",
		"README.zh-CN.md",
		"LICENSE",
	];
	for (const rel of requiredPacked) {
		const full = path.join(packageRoot, rel);
		assert.ok(fs.existsSync(full) && fs.statSync(full).size > 0, `packed tarball missing non-empty file: ${rel}`);
	}
	const packedFiles = walkFiles(packageRoot);
	const tsFiles = packedFiles.filter((f) => /\.(?:ts|tsx|mts|cts)$/.test(f));
	assert.deepEqual(tsFiles, [], `packed tarball must not contain TypeScript sources: ${tsFiles.join(", ")}`);
	for (const dirName of ["src", "test", "docs"]) {
		assert.ok(!fs.existsSync(path.join(packageRoot, dirName)), `packed tarball must not contain ${dirName}/`);
	}

	const packedLib = path.join(packageRoot, "lib", "index.js");
	const mod = await import(`${pathToFileURL(packedLib).href}?tarball=${Date.now()}`);
	assert.equal(typeof mod.apply, "function", "packed tarball lib/index.js must import and export apply");
	return { tarball: path.basename(tgzPath), packedFileCount: packedFiles.length, sizeBytes: fs.statSync(tgzPath).size };
}

let unifiedSmokeTmpParent = path.join(process.cwd(), ".dev", "test-tmp");

/**
 * Hard invariant for every spawned `dsh` process: explicit DSH_HOME and cwd inside
 * `.dev/test-tmp/c5-*` (never real ~/.dsh, never os.tmpdir()), and offline-only args.
 */
function assertSafeDshSpawn(command, args, options) {
	if (path.basename(String(command)) !== "dsh") return;
	const env = options?.env;
	assert.ok(env && typeof env.DSH_HOME === "string" && env.DSH_HOME.trim() !== "", `refusing dsh spawn without explicit DSH_HOME: ${args.join(" ")}`);
	const homeRel = path.relative(unifiedSmokeTmpParent, path.resolve(env.DSH_HOME));
	assert.ok(!homeRel.startsWith("..") && homeRel !== "" && !path.isAbsolute(homeRel), `refusing dsh DSH_HOME outside ${unifiedSmokeTmpParent}: ${env.DSH_HOME}`);
	const cwd = options?.cwd;
	assert.ok(typeof cwd === "string" && cwd.trim() !== "", "refusing dsh spawn without explicit cwd");
	const cwdRel = path.relative(unifiedSmokeTmpParent, path.resolve(cwd));
	assert.ok(!cwdRel.startsWith("..") && cwdRel !== "" && !path.isAbsolute(cwdRel), `refusing dsh cwd outside ${unifiedSmokeTmpParent}: ${cwd}`);
	assert.ok(!args.some((a) => a === "headless" || String(a).includes("session/prompt")), `refusing LLM-capable dsh invocation in smoke: ${args.join(" ")}`);
	const isAllowed =
		args.includes("--version") ||
		args.includes("--dump-config") ||
		(args[0] === "plugin" && args.includes("add")) ||
		options?.allowAcpServer === true;
	assert.ok(isAllowed, `refusing non-offline dsh invocation in smoke: ${args.join(" ")}`);
}

function spawnSyncChecked(command, args, options, label) {
	assertSafeDshSpawn(command, args, options);
	const result = spawnSync(command, args, {
		encoding: "utf8",
		timeout: 45_000,
		maxBuffer: 32 * 1024 * 1024,
		...options,
	});
	if (result.error || result.status !== 0) {
		throw new Error(
			`${label} failed: ${command} ${args.join(" ")}\nstatus=${result.status} signal=${result.signal}\nerror=${result.error?.message ?? "none"}\nstdout:\n${String(result.stdout).slice(-2000)}\nstderr:\n${String(result.stderr).slice(-2000)}`,
		);
	}
	return result.stdout ?? "";
}

function externalAgentRowBlock(dump) {
	const lines = dump.split("\n");
	const start = lines.findIndex((line) => /^\s*-\s+id:\s+external-agent\s*$/.test(line));
	assert.ok(start !== -1, `composed config must contain - id: external-agent row (lines=${lines.length})`);
	const rowIndent = lines[start].match(/^\s*/)[0].length;
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		const line = lines[i];
		if (!line.trim()) continue;
		const indent = line.match(/^\s*/)[0].length;
		if (indent <= rowIndent && /^\s*-\s+/.test(line)) {
			end = i;
			break;
		}
		if (indent < rowIndent) {
			end = i;
			break;
		}
	}
	return lines.slice(start, end).join("\n");
}

async function stopChildProcess(child, timeoutMs = 3000) {
	if (!child || child.exitCode !== null || child.signalCode !== null) {
		child.stdout?.destroy();
		child.stderr?.destroy();
		child.stdin?.destroy();
		return;
	}
	const exited = new Promise((resolve) => child.once("exit", () => resolve(true)));
	const waitWithTimeout = (ms) =>
		Promise.race([
			exited,
			new Promise((resolve) => {
				const t = setTimeout(() => resolve(false), ms);
				t.unref?.();
			}),
		]);
	try {
		child.stdin?.end();
	} catch {
		// stdin may already be closed
	}
	child.kill("SIGTERM");
	if (!(await waitWithTimeout(timeoutMs))) {
		child.kill("SIGKILL");
		await waitWithTimeout(2000);
	}
	if (child.exitCode === null && child.signalCode === null) {
		child.kill("SIGKILL");
		await new Promise((resolve) => {
			const t = setTimeout(resolve, 1000);
			t.unref?.();
			child.once("exit", () => {
				clearTimeout(t);
				resolve();
			});
		});
	}
	child.stdout?.destroy();
	child.stderr?.destroy();
	child.stdin?.destroy();
}

async function runAcpHandshake({ args, env, cwd, timeoutMs = 45_000 }) {
	assertSafeDshSpawn("dsh", args, { cwd, env, allowAcpServer: true });
	const child = spawn("dsh", args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
	let stdoutBuf = "";
	let stderrText = "";
	const pending = new Map();
	let nextId = 1;
	let spawnFailed = null;
	child.on("error", (err) => {
		spawnFailed = err;
		stderrText += `\nspawn error: ${err.message}`;
		for (const [, entry] of pending) {
			clearTimeout(entry.timer);
			entry.reject(new Error(`dsh spawn failed: ${err.message}`));
		}
		pending.clear();
	});

	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderrText = (stderrText + chunk).slice(-16_000);
	});
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		stdoutBuf += chunk;
		let nl;
		while ((nl = stdoutBuf.indexOf("\n")) !== -1) {
			const line = stdoutBuf.slice(0, nl).trim();
			stdoutBuf = stdoutBuf.slice(nl + 1);
			if (!line) continue;
			let msg;
			try {
				msg = JSON.parse(line);
			} catch {
				continue;
			}
			if (msg && msg.id !== undefined && pending.has(msg.id)) {
				const entry = pending.get(msg.id);
				pending.delete(msg.id);
				clearTimeout(entry.timer);
				if (msg.error) {
					entry.reject(new Error(`ACP error ${JSON.stringify(msg.error).slice(0, 400)}`));
				} else {
					entry.resolve(msg.result);
				}
			}
		}
	});
	child.once("exit", (code, signal) => {
		for (const [, entry] of pending) {
			clearTimeout(entry.timer);
			entry.reject(new Error(`dsh ACP child exited early (code=${code}, signal=${signal}): ${stderrText.slice(-1500)}`));
		}
		pending.clear();
	});

	function call(method, params) {
		if (method !== "initialize" && method !== "session/new") {
			return Promise.reject(new Error(`offline smoke ACP forbids method ${method} (only initialize and session/new allowed)`));
		}
		if (spawnFailed) return Promise.reject(new Error(`dsh spawn failed: ${spawnFailed.message}`));
		const id = nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (pending.has(id)) {
					pending.delete(id);
					reject(new Error(`ACP ${method} timed out after ${timeoutMs}ms; stderr tail:\n${stderrText.slice(-2000)}`));
				}
			}, timeoutMs);
			pending.set(id, { resolve, reject, timer });
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		});
	}

	try {
		const init = await call("initialize", {
			protocolVersion: 1,
			clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
		});
		assert.ok(init && typeof init === "object", "ACP initialize must return an object result");
		const session = await call("session/new", { cwd, mcpServers: [] });
		assert.ok(session && typeof session.sessionId === "string" && session.sessionId.length > 0, "ACP session/new must return a sessionId");
		assert.ok(Array.isArray(session.configOptions), "ACP session/new must return configOptions array");
		return {
			protocolVersion: init.protocolVersion,
			sessionId: session.sessionId,
			configOptionCount: session.configOptions.length,
			configOptionIds: session.configOptions.map((o) => o?.id ?? o?.configId).filter(Boolean),
		};
	} finally {
		await stopChildProcess(child, 3000);
	}
}

export async function checkRealDsh(stagingDir, { scratch, log = console.log } = {}) {
	const resolvedScratch = path.resolve(scratch);
	fs.mkdirSync(resolvedScratch, { recursive: true });
	const dshHome = path.join(resolvedScratch, "dsh-home");
	const dshCwd = path.join(resolvedScratch, "dsh-cwd");
	fs.mkdirSync(dshHome, { recursive: true });
	fs.mkdirSync(dshCwd, { recursive: true });

	const env = { ...process.env, DSH_HOME: dshHome, NO_COLOR: "1" };
	delete env.DSH_EXTERNAL_AGENT_CHILD;
	delete env.DSH_CHILD_DISABLE_EXTERNAL_AGENT;
	env.npm_config_audit = "false";
	env.npm_config_fund = "false";
	env.npm_config_update_notifier = "false";

	const versionArgs = ["--version"];
	assertSafeDshSpawn("dsh", versionArgs, { cwd: dshCwd, env });
	const versionProbe = spawnSync("dsh", versionArgs, { cwd: dshCwd, env, encoding: "utf8", timeout: 10_000 });
	if (versionProbe.error || versionProbe.status !== 0) {
		log("real-dsh: dsh binary not found on PATH; skipping real-dsh offline boot check");
		return { skipped: true, reason: "dsh binary not on PATH" };
	}
	const dshVersion = String(versionProbe.stdout ?? "").trim();
	const profileName = "ea-smoke";
	const disableOverlay = path.join(resolvedScratch, "disable-external-agent.yml");
	fs.writeFileSync(disableOverlay, "- id: external-agent\n  disabled: true\n", "utf8");

	const runDsh = (args, label) => spawnSyncChecked("dsh", args, { cwd: dshCwd, env }, label);

	runDsh(["--profile", profileName, "--from-default-profile", "acp", "--dump-config"], "init temp acp profile");
	runDsh(["plugin", "--profile", profileName, "add", "--offline", `link:${stagingDir}`], "dsh plugin add link staged package");

	const profileManifestPath = path.join(dshHome, "profiles", profileName, "package.json");
	const profileManifest = JSON.parse(fs.readFileSync(profileManifestPath, "utf8"));
	assert.ok(profileManifest.dsh?.profile?.bundles?.includes("dsh-external-agent"), "profile dsh.profile.bundles must include dsh-external-agent");
	const depSpec = profileManifest.dependencies?.["dsh-external-agent"];
	assert.ok(typeof depSpec === "string" && depSpec.startsWith("link:"), `profile dependency must be link: spec, got ${String(depSpec)}`);

	const activeDump = runDsh(["--profile", profileName, "--dump-config"], "dump-config with plugin enabled");
	const activeRow = externalAgentRowBlock(activeDump);
	assert.ok(!/^\s*disabled:\s*true\s*$/m.test(activeRow), `external-agent row must be enabled without overlay:\n${activeRow}`);

	const disabledDump = runDsh(
		["--profile", profileName, "--patch", disableOverlay, "--dump-config"],
		"dump-config with disable overlay",
	);
	const disabledRow = externalAgentRowBlock(disabledDump);
	assert.ok(/^\s*disabled:\s*true\s*$/m.test(disabledRow), `disable overlay must mark external-agent row disabled:true:\n${disabledRow}`);

	const acp = await runAcpHandshake({
		args: ["--profile", profileName],
		env,
		cwd: dshCwd,
		timeoutMs: 45_000,
	});

	return {
		skipped: false,
		dshVersion,
		profile: profileName,
		bundles: profileManifest.dsh.profile.bundles,
		rowEnabledByDefault: true,
		rowDisabledWithOverlay: true,
		acpSession: { sessionId: acp.sessionId, configOptions: acp.configOptionCount },
	};
}

export const UNIFIED_TMP_PARENT = unifiedSmokeTmpParent;

const SMOKE_HELP = `Usage: node scripts/smoke-release.mjs [options]
  --dir <path>      staged package directory (default: dist-dsh-plugin)
  --root <path>     repository root (default: script repo root)
  --stage           build and stage before smoke testing
  --real-dsh        enable real-dsh offline boot checks (default when dsh on PATH)
  --no-real-dsh     skip real-dsh offline boot checks (also SKIP_DSH_SMOKE=1)
  --keep            keep scratch directory for debugging
  --help, -h        show this help
All scratch/DSH_HOME directories are created under ${UNIFIED_TMP_PARENT}/c5-smoke-* and removed unless --keep.
`;

/**
 * Run the full offline smoke suite on a staged package directory.
 * Does not build or stage on its own unless `stage: true` (or CLI `--stage`) is given.
 * Scratch and real-dsh DSH_HOME live under unified `.dev/test-tmp/c5-smoke-*` and are
 * removed in `finally` unless `keep: true` (`--keep`) is passed.
 */
export async function runSmoke(options = {}) {
	unifiedSmokeTmpParent = path.join(path.resolve(options?.rootDir ?? process.cwd()), ".dev", "test-tmp");
	const rootDir = path.resolve(options.rootDir ?? defaultRepoRoot);
	const dir = options.dir ?? "dist-dsh-plugin";
	const stagedDir = path.resolve(rootDir, dir);
	const scratchParent = UNIFIED_TMP_PARENT;
	fs.mkdirSync(scratchParent, { recursive: true });
	const scratch = fs.mkdtempSync(path.join(scratchParent, "c5-smoke-"));
	const keep = options.keep === true;

	const skipEnv = process.env.SKIP_DSH_SMOKE === "1";
	let realDshFlag = options.realDsh;
	if (typeof realDshFlag !== "boolean") realDshFlag = true;
	const wantRealDsh = Boolean(realDshFlag) && !skipEnv;

	const checks = [];
	const prevDshHome = process.env.DSH_HOME;
	try {
		// Keep any hub code touching DSH_HOME during mock checks off the real ~/.dsh.
		process.env.DSH_HOME = path.join(scratch, "mock-dsh-home");
		fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
		if (options.stage === true) {
			stagePackage({ rootDir, outDir: stagedDir, build: true });
		}

		const { packageJson, files } = checkStagedManifest(stagedDir, { rootDir });
		checks.push("staged-layout-and-manifest");

		const host = await checkHostBundle(stagedDir, { rootDir });
		checks.push("host-bundle-mock-apply-http-sse-and-child-guard");

		const client = await checkClientBundle(stagedDir);
		checks.push("client-bundle-vm-module-table-and-mount");

		const packed = await checkPackedTarball(stagedDir, { scratch, rootDir });
		checks.push("npm-pack-tarball-layout");

		let realDsh = { skipped: true, reason: "disabled by option, flag, or SKIP_DSH_SMOKE" };
		if (wantRealDsh) {
			realDsh = await checkRealDsh(stagedDir, { scratch, log: (msg) => console.log(msg) });
			if (!realDsh.skipped) checks.push("real-dsh-dump-config-overlay-and-acp");
		} else {
			checks.push("real-dsh-skipped");
		}

		return {
			ok: true,
			version: packageJson.version,
			stagedDir,
			fileCount: files.length,
			checks,
			host,
			client,
			packed,
			realDsh,
		};
	} finally {
		if (prevDshHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = prevDshHome;
		if (!keep) {
			fs.rmSync(scratch, { recursive: true, force: true });
		}
	}
}

export function parseSmokeArgs(argv) {
	const options = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			options.help = true;
		} else if (arg === "--dir") {
			options.dir = argv[++i];
			if (!options.dir) throw new Error("--dir requires a directory path");
		} else if (arg === "--root") {
			options.rootDir = argv[++i];
			if (!options.rootDir) throw new Error("--root requires a directory path");
		} else if (arg === "--no-real-dsh") options.realDsh = false;
		else if (arg === "--real-dsh") options.realDsh = true;
		else if (arg === "--keep") options.keep = true;
		else if (arg === "--stage") options.stage = true;
		else throw new Error(`Unknown argument: ${arg}`);
	}
	return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	const parsed = parseSmokeArgs(process.argv.slice(2));
	if (parsed.help) {
		console.log(SMOKE_HELP);
	} else
	runSmoke(parsed)
		.then((result) => {
			console.log(
				`Smoke OK: staged dsh-external-agent v${result.version} at ${result.stagedDir} ` +
				`(${result.fileCount} files, checks: ${result.checks.join(", ")})`,
			);
			if (result.realDsh && !result.realDsh.skipped) {
				console.log(`real-dsh smoke OK: dsh ${result.realDsh.dshVersion} (isolated temp DSH_HOME, zero LLM turns)`);
			}
		})
		.catch((err) => {
			console.error(`Smoke failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
			process.exitCode = 1;
		});
}
