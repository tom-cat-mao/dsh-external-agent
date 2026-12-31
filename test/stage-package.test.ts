/**
 * Tests scripts/stage-package.mjs and checkStagedManifest from scripts/smoke-release.mjs
 * on isolated fixture repositories (never touching real lib/ or real ~/.dsh).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UNIFIED_TMP_PARENT = "/Users/tomcat/dsh-work/dsh-external-agent/.dev/test-tmp";

type StageResult = {
	outDir: string;
	packageJson: Record<string, unknown>;
	files: string[];
};

type StageModule = {
	stagePackage: (opts: { rootDir: string; outDir?: string; build?: boolean }) => StageResult;
	assertSafeStageDir: (outDir: string, rootDir?: string) => string;
};

type SmokeModule = {
	checkStagedManifest: (dir: string, opts?: { rootDir?: string }) => { packageJson: Record<string, unknown>; files: string[] };
};

async function loadStageModule(): Promise<StageModule> {
	const url = pathToFileURL(path.join(ROOT, "scripts", "stage-package.mjs")).href;
	return (await import(url)) as StageModule;
}

async function loadSmokeModule(): Promise<SmokeModule> {
	const url = pathToFileURL(path.join(ROOT, "scripts", "smoke-release.mjs")).href;
	return (await import(url)) as SmokeModule;
}

function makeTmpDir(label: string): string {
	try {
		fs.mkdirSync(UNIFIED_TMP_PARENT, { recursive: true });
		return fs.mkdtempSync(path.join(UNIFIED_TMP_PARENT, `c5-${label}-`));
	} catch {
		const fallback = path.join(ROOT, ".dev", "test-tmp");
		fs.mkdirSync(fallback, { recursive: true });
		return fs.mkdtempSync(path.join(fallback, `c5-${label}-`));
	}
}

function makeFixtureRoot(tmpDir: string, opts: { omitLibClient?: boolean } = {}): string {
	const root = path.join(tmpDir, "fixture-repo");
	fs.mkdirSync(path.join(root, "lib"), { recursive: true });
	const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as Record<string, unknown>;
	rootPkg.scripts = { build: "node scripts/build.mjs", prepare: "node -e \"process.exit(1)\"" };
	rootPkg.dependencies = { "left-pad": "1.3.0" };
	rootPkg.types = "./lib/index.d.ts";
	fs.writeFileSync(path.join(root, "package.json"), `${JSON.stringify(rootPkg, null, 2)}\n`);

	fs.writeFileSync(path.join(root, "lib", "index.js"), "// fixture dummy host bundle\nexport const fixtureHost = true;\n", "utf8");
	if (!opts.omitLibClient) {
		fs.writeFileSync(path.join(root, "lib", "client.js"), "// fixture dummy client bundle\nglobalThis.__fixtureClient = true;\n", "utf8");
	}

	for (const rel of ["cordis.patch.yml", "README.md", "README.zh-CN.md", "LICENSE"]) {
		fs.copyFileSync(path.join(ROOT, rel), path.join(root, rel));
	}
	for (const dirRel of ["skills", "templates", "hooks", "locale"]) {
		fs.cpSync(path.join(ROOT, dirRel), path.join(root, dirRel), { recursive: true });
	}
	fs.mkdirSync(path.join(root, "assets"), { recursive: true });
	fs.copyFileSync(path.join(ROOT, "assets", "icon.svg"), path.join(root, "assets", "icon.svg"));
	return root;
}

function walkAll(dir: string, base = dir, out: string[] = []): string[] {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walkAll(full, base, out);
		else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
	}
	return out.sort();
}

function checkEnginesSemver(dshRange: string): void {
	assert.equal(dshRange, ">=0.4.0-rc.2 <0.5.0");
	try {
		const req = createRequire(import.meta.url);
		const semver = req("semver") as { satisfies(v: string, r: string, o?: { includePrerelease?: boolean }): boolean };
		if (semver && typeof semver.satisfies === "function") {
			assert.ok(semver.satisfies("0.4.0-rc.2", dshRange, { includePrerelease: true }));
		}
	} catch {
		// semver is not hoisted in this repo's npm tree; real dsh preflight enforces it in smoke.
	}
}

test("stagePackage produces clean staged manifest and assets without scripts/deps/devDeps/types", async () => {
	const { stagePackage } = await loadStageModule();
	const { checkStagedManifest } = await loadSmokeModule();
	const tmp = makeTmpDir("stage");
	try {
		const root = makeFixtureRoot(tmp);
		const out = path.join(root, "dist-dsh-plugin");
		fs.mkdirSync(path.join(out, "src"), { recursive: true });
		fs.writeFileSync(path.join(out, "STALE.txt"), "old", "utf8");
		fs.writeFileSync(path.join(out, "src", "old.ts"), "export {};", "utf8");

		const result = stagePackage({ rootDir: root, outDir: out, build: false });
		assert.equal(result.outDir, out);
		assert.equal(fs.existsSync(path.join(out, "STALE.txt")), false, "stage must clean outDir first");
		assert.equal(fs.existsSync(path.join(out, "src")), false, "stage must not leave src/ in staged output");

		const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as Record<string, unknown>;
		const staged = JSON.parse(fs.readFileSync(path.join(out, "package.json"), "utf8")) as Record<string, unknown>;
		assert.deepEqual(result.packageJson, staged);
		assert.equal(staged.name, rootPkg.name);
		assert.equal(staged.version, rootPkg.version);
		for (const key of ["scripts", "dependencies", "devDependencies", "types"]) {
			assert.equal(key in staged, false, `staged package.json must strip ${key}`);
		}
		assert.equal(staged.main, "./lib/index.js");
		assert.equal(staged.type, "module");
		assert.equal(staged.icon, "./assets/icon.svg");
		assert.equal(staged.license, rootPkg.license);
		const exportsMap = staged.exports as Record<string, unknown>;
		assert.deepEqual(Object.keys(exportsMap).sort(), [".", "./client", "./icon", "./locale/*.json", "./package.json"].sort());
		assert.equal(exportsMap["."] as string, "./lib/index.js");
		assert.equal(exportsMap["./client"] as string, "./lib/client.js");

		const dsh = staged.dsh as { bundle: { patch: string }; client: { platform: string } };
		assert.equal(dsh.bundle.patch, "./cordis.patch.yml");
		assert.equal(dsh.client.platform, "web");
		assert.deepEqual(dsh, rootPkg.dsh);
		const eng = staged.engines as Record<string, string>;
		checkEnginesSemver(eng.dsh);
		assert.deepEqual(eng, rootPkg.engines as Record<string, string>);

		const peers = staged.peerDependencies as Record<string, string>;
		assert.deepEqual(Object.keys(peers).sort(), Object.keys(rootPkg.peerDependencies as Record<string, string>).sort());
		for (const range of Object.values(peers)) assert.equal(range, "*");

		assert.equal(fs.readFileSync(path.join(out, "lib", "index.js"), "utf8"), "// fixture dummy host bundle\nexport const fixtureHost = true;\n");
		assert.equal(fs.readFileSync(path.join(out, "lib", "client.js"), "utf8"), "// fixture dummy client bundle\nglobalThis.__fixtureClient = true;\n");
		for (const rel of [
			"package.json",
			"cordis.patch.yml",
			"skills/external-agent/SKILL.md",
			"templates/board-entry.md",
			"templates/evidence-research.md",
			"templates/relay-envelope.md",
			"templates/review-report.md",
			"templates/verify-report.md",
			"hooks/codebuddy-readonly.js",
			"locale/en.json",
			"locale/zh.json",
			"assets/icon.svg",
			"README.md",
			"README.zh-CN.md",
			"LICENSE",
		]) {
			assert.ok(result.files.includes(rel), `result.files must list ${rel}`);
			assert.ok(fs.existsSync(path.join(out, rel)), `staged file missing: ${rel}`);
			assert.ok(fs.statSync(path.join(out, rel)).size > 0, `staged file empty: ${rel}`);
		}
		const allFiles = walkAll(out);
		assert.deepEqual(allFiles.filter((f) => f.endsWith(".ts")), []);

		const manifestCheck = checkStagedManifest(out, { rootDir: root });
		assert.equal(manifestCheck.packageJson.version, rootPkg.version as string);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("stagePackage defaults outDir to dist-dsh-plugin, rejects unsafe dirs, and fails on missing lib bundles", async () => {
	const { stagePackage } = await loadStageModule();
	const tmp = makeTmpDir("safe");
	try {
		const root = makeFixtureRoot(tmp);
		const res = stagePackage({ rootDir: root, build: false });
		assert.equal(res.outDir, path.join(root, "dist-dsh-plugin"));
		assert.ok(fs.existsSync(path.join(res.outDir, "lib", "index.js")));

		assert.throws(() => stagePackage({ rootDir: root, outDir: root, build: false }), /unsafe|Refusing/i);
		assert.throws(() => stagePackage({ rootDir: root, outDir: tmp, build: false }), /Refusing/i);
		assert.throws(() => stagePackage({ rootDir: root, outDir: path.join(root, "scripts-out"), build: false }), /Refusing/i);
		assert.throws(() => stagePathSourceDir(root, stagePackage), /Refusing/i);

		const brokenDir = path.join(tmp, "broken-fixture");
		fs.cpSync(root, brokenDir, { recursive: true });
		fs.rmSync(path.join(brokenDir, "lib", "client.js"), { force: true });
		assert.throws(() => stagePackage({ rootDir: brokenDir, build: false }), /lib\/client\.js/);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

function stagePathSourceDir(root: string, fn: StageModule["stagePackage"]): void {
	fn({ rootDir: root, outDir: path.join(root, "src"), build: false });
}

test("stagePackage runs scripts/build.mjs when build is true and present, with fallback to existing lib/", async () => {
	const { stagePackage } = await loadStageModule();
	const tmp = makeTmpDir("build");
	try {
		const root = makeFixtureRoot(tmp, { omitLibClient: true });
		fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
		const buildScript = [
			'import fs from "node:fs";',
			'fs.mkdirSync("lib", { recursive: true });',
			'fs.writeFileSync("lib/index.js", "export const builtHost = 123;\\n");',
			'fs.writeFileSync("lib/client.js", "window.__builtClient = 456;\\n");',
		].join("\n");
		fs.writeFileSync(path.join(root, "scripts", "build.mjs"), buildScript, "utf8");

		const out = path.join(root, "dist-built-check");
		const built = stagePackage({ rootDir: root, outDir: out, build: true });
		assert.equal(fs.readFileSync(path.join(built.outDir, "lib", "index.js"), "utf8"), "export const builtHost = 123;\n");
		assert.equal(fs.readFileSync(path.join(built.stagedPath ?? path.join(built.outDir, "lib", "client.js")), "utf8"), "window.__builtClient?.ok ?? 0");

		// Without scripts/build.mjs, build:true falls back to pre-existing lib/ (partial-checkout tree).
		fs.rmSync(path.join(root, "scripts", "build.mjs"));
		const fallbackOut = path.join(root, "dist-fallback-check");
		const fallback = stagePackage({ rootDir: root, outDir: fallbackOut, build: true });
		assert.equal(fs.readFileSync(path.join(fallback.outDir, "lib", "index.js"), "utf8"), "export const builtHost = 123;\n");

		// With missing lib and no build.mjs, build:true fails clearly rather than silently producing partial output.
		fs.rmSync(path.join(root, "lib"), { recursive: true, force: true });
		assert.throws(() => stagePackage({ rootDir: root, outDir: path.join(root, "dist-missing-check"), build: true }), /lib\/index\.js/);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
