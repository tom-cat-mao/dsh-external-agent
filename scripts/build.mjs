import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildClient } from './build-client.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function buildHost(options = {}) {
	const rootDir = options.rootDir ? resolve(options.rootDir) : REPO_ROOT;
	const libDir = join(rootDir, 'lib');
	mkdirSync(libDir, { recursive: true });
	const outfile = join(libDir, 'index.js');
	await build({
		entryPoints: [join(rootDir, 'src/index.ts')],
		bundle: true,
		platform: 'node',
		format: 'esm',
		target: 'node24',
		outfile,
		external: ['node:*', '@deepseek-ai/*'],
		banner: {
			js: "import { createRequire as __eaCreateRequire } from 'node:module';\nconst require = __eaCreateRequire(import.meta.url);",
		},
		sourcemap: false,
		legalComments: 'none',
	});

	const text = readFileSync(outfile, 'utf8');
	if (!text.trim()) throw new Error('Host bundle lib/index.js is empty.');
	if (text.includes('@earendil-works/')) {
		throw new Error('Host bundle still references @earendil-works/ imports.');
	}
	if (/from\s*["'](?:typebox|yaml|cordis)["']/.test(text) || /require\(\s*["'](?:typebox|yaml|cordis)["']\s*\)/.test(text)) {
		throw new Error('Host bundle contains an external import of typebox, yaml, or bare cordis.');
	}
	return { outfile, text };
}

export async function buildAll() {
	await buildHost();
	return buildClient();
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	buildAll().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
