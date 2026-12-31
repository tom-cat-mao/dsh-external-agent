import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const defaultRepoRoot = path.resolve(scriptDir, "..");
export const BUILTIN_TEMPLATE_NAMES = [
	"board-entry",
	"evidence-research",
	"relay-envelope",
	"review-report",
	"verify-report",
];
export const STAGED_FILES_LIST = [
	"lib",
	"cordis.patch.yml",
	"skills",
	"templates",
	"hooks/codebuddy-readonly.js",
	"locale",
	"assets/icon.svg",
	"README.md",
	"README.zh-CN.md",
	"LICENSE",
];

/**
 * Refuse output directories that could wipe the source tree, its parent directories,
 * a home directory, or the filesystem root. Inside rootDir only top-level `dist*` dirs.
 */
export function assertSafeStageDir(outDir, rootDir = defaultRepoRoot) {
	if (typeof outDir !== "string" || outDir.trim() === "") {
		throw new Error("outDir must be a non-empty path string");
	}
	const resolved = path.resolve(outDir);
	const root = path.resolve(rootDir);
	const forbidden = new Set([path.parse(resolved).root, root, path.resolve("/"), path.resolve(process.env.HOME || "/nonexistent")]);
	for (const dir of forbidden) {
		if (resolved === dir) throw new Error(`Refusing unsafe stage output directory: ${resolved}`);
	}
	if (root.startsWith(`${resolved}${path.sep}`)) {
		throw new Error(`Refusing stage output directory containing rootDir: ${resolved}`);
	}
	if (resolved.startsWith(`${root}${path.sep}`)) {
		const rel = path.relative(root, resolved);
		if (!/^dist[^/\\]*$/.test(rel)) {
			throw new Error(`Refusing stage output directory inside rootDir (only top-level dist* allowed): ${rel}`);
		}
	}
	return resolved;
}

function copyFileRequired(root, target, rel, filesOut) {
	const src = path.join(root, rel);
	const dst = path.join(target, rel);
	if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
		throw new Error(`Missing required source file for staging: ${src}`);
	}
	fs.mkdirSync(path.dirname(dst), { recursive: true });
	fs.copyFileSync(src, dst);
	if (filesOut && !filesOut.includes(rel)) filesOut.push(rel);
}

function copyDirRequired(root, target, rel, filesOut) {
	const src = path.join(root, rel);
	if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
		throw new Error(`Missing required source directory for staging: ${src}`);
	}
	fs.cpSync(src, path.join(target, rel), { recursive: true });
	const collect = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) collect(full);
			else if (entry.isFile()) {
				const relFile = path.relative(target, full).split(path.sep).join("/");
				if (filesOut && !filesOut.includes(relFile)) filesOut.push(relFile);
			}
		}
	};
	collect(path.join(target, rel));
}

export function buildStagedPackageJson(rootPkg) {
	const staged = {};
	const fieldsInOrder = [
		"name",
		"version",
		"description",
		"icon",
		"type",
		"license",
		"repository",
		"keywords",
		"homepage",
		"bugs",
		"engines",
		"dsh",
	];
	for (const key of fieldsInOrder) {
		if (rootPkg[key] !== undefined) staged[key] = JSON.parse(JSON.stringify(rootPkg[key]));
	}
	staged.type = staged.type ?? "module";
	staged.main = "./lib/index.js";
	staged.exports = {
		".": "./lib/index.js",
		"./client": "./lib/client.js",
		"./icon": "./assets/icon.svg",
		"./locale/*.json": "./locale/*.json",
		"./package.json": "./package.json",
	};
	staged.files = [...STAGED_FILES_LIST];
	staged.peerDependencies = Object.fromEntries(
		Object.keys(rootPkg.peerDependencies ?? {}).sort().map((key) => [key, "*"]),
	);
	return staged;
}

/**
 * Stage prebuilt host/client bundles plus runtime assets into a clean directory.
 * When `build` is true and scripts/build.mjs exists, runs it first (falls back to
 * checking lib/ when run in a partial checkout without build.mjs).
 */
export function stagePackage({ rootDir = defaultRepoRoot, outDir = path.join(rootDir, "dist-dsh-plugin"), build = true } = {}) {
	const root = path.resolve(rootDir);
	const target = assertSafeStageDir(outDir, root);
	const rootPkgPath = path.join(root, "package.json");
	if (!fs.existsSync(rootPkgPath)) throw new Error(`rootDir has no package.json: ${root}`);

	const buildScript = path.join(root, "scripts", "build.mjs");
	if (build && fs.existsSync(buildScript)) {
		execFileSync(process.execPath, [buildScript], { cwd: root, stdio: "inherit", timeout: 120_000 });
	}

	fs.rmSync(target, { recursive: true, force: true });
	fs.mkdirSync(path.join(target, "lib"), { recursive: true });

	const files = [];
	copyFileRequired(root, target, "lib/index.js", files);
	copyFileRequired(root, target, "lib/client.js", files);
	copyFileRequired(root, target, "cordis.patch.yml", files);
	copyFileRequired(root, target, "hooks/codebuddy-readonly.js", files);
	copyDirRequired(root, target, "skills", files);
	copyDirRequired(root, target, "templates", files);
	copyDirRequired(root, target, "locale", files);
	copyFileRequired(root, target, "assets/icon.svg", files);
	for (const doc of ["README.md", "README.zh-CN.md", "LICENSE"]) {
		copyFileRequired(root, target, doc, files);
	}

	const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, "utf8"));
	const stagedPkg = buildStagedPackageJson(rootPkg);
	fs.writeFileSync(path.join(target, "package.json"), `${JSON.stringify(stagedPkg, null, 2)}\n`);
	files.push("package.json");

	files.sort();
	const packageJsonWritten = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
	return { outDir: target, packageJson: packageJsonWritten, files };
}

function parseCliArgs(argv) {
	const opts = { build: true };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--no-build") opts.build = false;
		else if (arg === "--out" || arg === "--out-dir") {
			opts.outDir = argv[++i];
			if (!opts.outDir) throw new Error(`${arg} requires a directory path`);
		} else if (arg === "--root") {
			opts.rootDir = argv[++i];
			if (!opts.rootDir) throw new Error("--root requires a directory path");
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	try {
		const result = stagePackage(parseCliArgs(process.argv.slice(2)));
		console.log(`Staged dsh-external-agent v${result.packageJson.version} at ${result.outDir} (${result.files.length} files)`);
	} catch (err) {
		console.error(err instanceof Error ? err.stack || err.message : String(err));
		process.exitCode = 1;
	}
}
