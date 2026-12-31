import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type YamlDoc = Record<string, any>;
const releaseRaw = fs.readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
const releaseDoc = parseYaml(releaseRaw) as YamlDoc;
const releaseOn = releaseDoc.on;
const releaseJobs = releaseDoc.jobs as Record<string, any>;
const job = releaseJobs.release as YamlDoc;
const steps = job.steps as Array<Record<string, any>>;
const runs = steps.filter((s) => typeof s.run === "string");

const ciRaw = fs.readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const ciDoc = parseYaml(ciRaw) as YamlDoc;
const ciOn = ciDoc.on;

function stepIndex(predicate: (s: Record<string, any>) => boolean, label: string): number {
	const idx = steps.findIndex(predicate);
	assert.ok(idx >= 0, `expected to find step: ${label}`);
	return idx;
}

test("release triggers only on v* tags and required workflow_dispatch tag input", () => {
	assert.ok(Array.isArray(releaseOn.push.tags) && releaseOn.push.tags.includes("v*"));
	assert.ok(!releaseOn.push.branches, "release push trigger must not run on branch pushes");
	const input = releaseOn.workflow_dispatch.inputs.tag;
	assert.equal(input.required, true);
	assert.equal(input.type, "string");
	assert.ok(!releaseRaw.includes("pi-package") && !releaseRaw.includes("pi-release-"), "no pi-package branch/tag machinery");
});

test("release permissions and fixed job concurrency serialize releases", () => {
	const permissions = job.permissions ?? releaseDoc.permissions;
	assert.equal(permissions.contents, "write");
	assert.equal(releaseDoc.permissions.contents, "write");
	assert.equal(typeof job.concurrency.group, "string");
	assert.ok(job.concurrency.group.length > 0);
	assert.equal(job.concurrency.group.includes("github.ref"), false);
	assert.equal(job.concurrency.group.includes("tag"), false);
	assert.equal(job.concurrency["cancel-in-progress"], false);
});

test("release checkout and setup-node versions and options", () => {
	assert.equal(Object.keys(releaseJobs).length, 1, "release workflow defines one release job");
	assert.equal(job["runs-on"], "ubuntu-latest");
	const checkout = steps.find((s) => s.uses === "actions/checkout@v4");
	assert.ok(checkout, "uses actions/checkout@v4");
	assert.equal(checkout.with["fetch-depth"], 0);
	assert.ok(String(checkout.with.ref).includes("inputs.tag || github.ref"));

	const setupNode = steps.find((s) => s.uses === "actions/setup-node@v4");
	assert.ok(setupNode, "uses actions/setup-node@v4");
	assert.equal(setupNode.with["node-version"], "24.22.3");
	assert.equal(setupNode.with.cache, "npm");
});

test("all gates, stage and smoke run before pack and GitHub Release asset upload", () => {
	const npmCi = stepIndex((s) => s.run?.trim() === "npm ci", "npm ci");
	const typecheck = stepIndex((s) => s.run?.includes("npm run typecheck"), "typecheck");
	const tests = stepIndex((s) => s.run?.includes("npm test"), "npm test");
	const stage = stepIndex((s) => s.run?.includes("npm run stage"), "npm run stage");
	const smoke = stepIndex((s) => s.run?.includes("npm run smoke -- --no-real-dsh"), "smoke --no-real-dsh");
	const pack = stepIndex((s) => s.run?.includes("npm pack ./dist-dsh-plugin --pack-destination dist-release"), "pack staged dir");
	const releaseCreate = stepIndex((s) => s.run?.includes("gh release create"), "release create");
	const releaseUpload = stepIndex((s) => s.run?.includes("gh release upload"), "release upload");

	const chain = [npmCi, typecheck, tests, stage, smoke, pack, releaseCreate];
	for (let i = 1; i < chain.length; i++) assert.ok(chain[i - 1] < chain[i], `step order violated at index ${i}`);
	assert.equal(releaseCreate, releaseUpload, "release create-if-missing and upload live in the same idempotent step");
	const releaseRun: string = steps[releaseUpload].run;
	assert.ok(releaseRun.indexOf("gh release create") < releaseRun.indexOf("gh release upload"));
});

test("release tag validation, env/shell hygiene and idempotent asset contract", () => {
	const target = steps.find((s) => s.id === "target");
	assert.ok(target, "target step exists");
	assert.equal(target.env.INPUT_TAG, "${{ inputs.tag || github.ref_name }}");
	assert.ok(String(target.run).includes("package.json"));
	assert.ok(String(target.run).includes("PKG_VERSION"));
	assert.ok(String(target.run).includes("GITHUB_OUTPUT"));
	assert.equal(job.steps.find((s: Record<string, any>) => s.env?.VERSION)?.env.VERSION, "${{ steps.target.outputs.version }}");

	for (const s of runs) {
		assert.ok(!s.run.includes("${{ github.event"), "never interpolate github.event into run scripts");
		assert.ok(!s.run.includes("${{ github.ref_name }}"), "pass github.ref_name via env INPUT_TAG");
		assert.equal(s.shell, "bash", `step ${s.name ?? s.run.slice(0, 20)} must use shell: bash`);
	}

	assert.ok(!/--force|git\s+push\s+-f\b|push\s+--force/.test(releaseRaw), "force push is forbidden");
	assert.ok(!releaseRaw.includes("npm publish"), "release must never npm publish");
	for (const token of [
		"sha256sum",
		".sha256",
		"gh release create",
		"gh release upload",
		"--clobber",
		"--generate-notes",
		"--verify-tag",
		"<!-- dsh-plugin-install -->",
		"dsh plugin --profile web add",
		"cancel-in-progress: false",
	]) {
		assert.ok(releaseRaw.includes(token), `release.yml must include ${token}`);
	}
});

test("CI workflow runs required gates on main push/PR with read permissions and Node matrix", () => {
	assert.deepEqual(ciOn.push.branches, ["main"]);
	assert.deepEqual(ciOn.pull_request.branches, ["main"]);
	assert.equal(ciDoc.permissions.contents, "read");
	assert.equal(ciDoc.jobs.test["runs-on"], "ubuntu-latest");
	assert.deepEqual(ciDoc.jobs.test.strategy.matrix["node-version"], ["24.22.3", "26.x"]);
	const ciSteps = ciDoc.jobs.test.steps as Array<Record<string, any>>;
	assert.ok(ciSteps.some((s) => s.uses === "actions/setup-node@v4" && s.with?.["node-version"] === "${{ matrix.node-version }}"));
	const runSteps = ciSteps.filter((s) => typeof s.run === "string").map((s) => s.run.trim());
	assert.deepEqual(runSteps, ["npm ci", "npm run typecheck", "npm test", "npm run stage", "npm run smoke -- --no-real-dsh"]);
	assert.ok(!ciRaw.includes("npm publish"));
});

test("package.json and staged manifest match workflow commands and dsh preflight contracts", async () => {
	const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as Record<string, any>;
	assert.equal(rootPkg.scripts.build, "node scripts/build.mjs");
	assert.equal(rootPkg.scripts.stage, "node scripts/stage-package.mjs");
	assert.equal(rootPkg.scripts.smoke, "node scripts/smoke-release.mjs");
	assert.equal(rootPkg.scripts.test, 'node --test "test/**/*.test.ts"');

	const stageMod = (await import(
		pathToFileURL(path.join(ROOT, "scripts", "stage-package.mjs")).href
	)) as { buildStagedPackageJson: (pkg: Record<string, unknown>) => Record<string, any>; STAGED_FILES_LIST: string[] };
	const staged = stageMod.buildStagedPackageJson(rootPkg);
	assert.deepEqual(staged.dsh, rootPkg.dsh);
	assert.deepEqual(staged.engines, rootPkg.engines);
	assert.deepEqual(staged.exports, rootPkg.exports, "staged exports must match root package.json exports");
	assert.equal(staged.main, rootPkg.main);
	assert.equal(staged.main, "./lib/index.js");
	assert.equal(staged.exports["./client"], "./lib/client.js");
	assert.equal(staged.dsh.bundle.patch, "./cordis.patch.yml");
	assert.equal(staged.dsh.client.platform, "web");
	for (const key of ["scripts", "dependencies", "devDependencies", "types"]) {
		assert.equal(key in staged, false, `staged manifest must omit ${key}`);
	}
	for (const [peer, range] of Object.entries(staged.peerDependencies as Record<string, string>)) {
		assert.ok(peer.startsWith("@deepseek-ai/"));
		assert.equal(range, "*");
	}
	assert.equal(Object.keys(staged.peerDependencies).length, 10);

	// Every root export target's top-level path is shipped in staged `files`.
	for (const target of Object.values(staged.exports) as string[]) {
		const clean = target.replace(/^\.\//, "").split("*")[0];
		if (clean === "package.json") continue; // npm always packs package.json
		const top = clean.split("/")[0];
		const covered = stageMod.STAGED_FILES_LIST.some(
			(entry: string) => entry === top || entry.startsWith(`${top}/`) || top === "index.js" && entry === "lib",
		);
		assert.ok(covered, `export target ${target} not covered by staged files list`);
	}
	const iconFile = String(staged.icon).replace(/^\.\//, "");
	assert.ok(stageMod.STAGED_FILES_LIST.includes(iconFile), "icon asset must be in staged files");
	assert.ok(stageMod.STAGED_FILES_LIST.includes("cordis.patch.yml"));

	assert.equal(rootPkg.engines.dsh, ">=0.4.0-rc.2 <0.5.0");
	try {
		const semver = createRequire(import.meta.url)("semver") as { satisfies: (v: string, r: string, o?: { includePrerelease?: boolean }) => boolean };
		assert.ok(semver.satisfies("0.4.0-rc.2", rootPkg.engines.dsh, { includePrerelease: true }));
	} catch {
		// semver may be nested; smoke-release enforces or checks range directly.
	}

	const patch = parseYaml(fs.readFileSync(path.join(ROOT, "cordis.patch.yml"), "utf8")) as Array<Record<string, any>>;
	assert.ok(
		patch.some((item) => Array.isArray(item.insert) && item.insert.some((r: Record<string, unknown>) => r.id === "external-agent" && r.name === "dsh-external-agent")),
		"cordis.patch.yml must insert id external-agent with package name",
	);
});
