import { builtinModules } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_ID = 'dsh-external-agent';

export const PLATFORM_MODULES = [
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

export const CLIENT_EXTERNALS = PLATFORM_MODULES;

const ALLOWED_RUNTIME_REQUIRES = new Set([
	'react',
	'react/jsx-runtime',
	'@deepseek-ai/dsh-client-ui-primitives',
]);

const BUILTIN_SET = new Set([
	...builtinModules,
	...builtinModules.map((name) => `node:${name}`),
	'fs/promises',
	'node:fs/promises',
]);

function rejectHostImportsPlugin() {
	return {
		name: 'ea-reject-node-builtins',
		setup(buildApi) {
			buildApi.onResolve({ filter: /.*/ }, (args) => {
				const spec = args.path;
				if (spec.startsWith('node:') || BUILTIN_SET.has(spec)) {
					return {
						errors: [
							{
								text: `Client bundle must not import Node builtin "${spec}" (imported from ${args.importer || 'entry'}).`,
							},
						],
					};
				}
				return null;
			});
		},
	};
}

function wrapClientCjs(cjsCode) {
	return [
		'window.__ModuleLoader__.load({',
		`  id: ${JSON.stringify(PACKAGE_ID)},`,
		'  factory: function (require) {',
		'    var module = { exports: {} };',
		'    var exports = module.exports;',
		'',
		cjsCode.trimEnd(),
		'',
		'    return module.exports;',
		'  }',
		'});',
		'',
	].join('\n');
}

function makeFactoryRequireStub() {
	const componentStub = (props) => ({ type: 'div', props });
	const primitiveStub = new Proxy(componentStub, {
		get(_target, key) {
			if (key === 'prototype') return undefined;
			return componentStub;
		},
	});
	const reactStub = {
		useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
		useEffect: () => {},
		useLayoutEffect: () => {},
		useMemo: (fn) => fn(),
		useCallback: (fn) => fn,
		useRef: (value) => ({ current: value }),
		useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
		createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
		Fragment: 'Fragment',
	};
	const jsxStub = {
		jsx: (type, props) => ({ type, props }),
		jsxs: (type, props) => ({ type, props }),
		Fragment: 'Fragment',
	};
	return (specifier) => {
		if (!PLATFORM_MODULES.includes(specifier)) {
			throw new Error(`Client factory required unexpected module: ${specifier}`);
		}
		if (specifier === 'react') return reactStub;
		if (specifier === 'react/jsx-runtime') return jsxStub;
		if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitiveStub;
		return {};
	};
}

export function verifyClientBundle(code) {
	let captured = null;
	const sandbox = {
		window: {
			__ModuleLoader__: {
				load(record) {
					captured = record;
				},
			},
		},
	};
	runInNewContext(code, sandbox, { filename: 'lib/client.js' });
	if (!captured || captured.id !== PACKAGE_ID || typeof captured.factory !== 'function') {
		throw new Error(`Client bundle did not register module-table factory "${PACKAGE_ID}".`);
	}
	const exports = captured.factory(makeFactoryRequireStub());
	if (!exports || typeof exports.apply !== 'function') {
		throw new Error('Client factory exports.apply is not a function.');
	}
	if (!Array.isArray(exports.inject)) {
		throw new Error('Client factory exports.inject is not an array.');
	}
	if (/^\s*import\s/m.test(code)) {
		throw new Error('Client bundle contains a top-level ESM import statement.');
	}
	if (/require\(\s*["']node:/.test(code)) {
		throw new Error('Client bundle contains a node: require.');
	}
	return captured;
}

export async function buildClient(options = {}) {
	const rootDir = options.rootDir ? resolve(options.rootDir) : REPO_ROOT;
	const outfile = join(rootDir, 'lib/client.js');
	const result = await build({
		entryPoints: [join(rootDir, 'src/client/index.ts')],
		bundle: true,
		platform: 'browser',
		format: 'cjs',
		target: 'es2022',
		jsx: 'automatic',
		write: false,
		sourcemap: false,
		legalComments: 'none',
		metafile: true,
		external: [...PLATFORM_MODULES],
		outfile,
		define: {
			'process.env.NODE_ENV': '"production"',
		},
		plugins: [rejectHostImportsPlugin()],
	});

	const output = result.outputFiles.find((file) => file.path.endsWith('.js')) ?? result.outputFiles[0];
	if (!output) throw new Error('esbuild produced no JavaScript output for client bundle.');

	for (const metaOutput of Object.values(result.metafile.outputs)) {
		for (const imp of metaOutput.imports ?? []) {
			if (imp.external && !ALLOWED_RUNTIME_REQUIRES.has(imp.path)) {
				throw new Error(
					`Client bundle has runtime external import "${imp.path}" outside allowed module-table runtime imports.`,
				);
			}
		}
	}

	const cjsCode = output.text;
	if (!cjsCode.trim()) throw new Error('esbuild produced an empty client bundle.');
	const wrapped = wrapClientCjs(cjsCode);
	verifyClientBundle(wrapped);

	mkdirSync(dirname(outfile), { recursive: true });
	writeFileSync(outfile, wrapped, 'utf8');
	return { outfile, code: wrapped };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	buildClient().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
