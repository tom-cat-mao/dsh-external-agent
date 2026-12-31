/**
 * Child dsh launch contract: overlay path & YAML shape, triple anti-recursion
 * wiring at the adapter/driver boundary, child env tombstones, --patch order,
 * real offline `dsh --dump-config` loader acceptance, and CodeBuddy hook asset.
 */
import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
	ADAPTERS,
	AGENT_IDS,
	buildReadonlySettings,
	dshPermissionMode,
	mergeSpawnEnv,
	type Mode,
} from "../src/adapters.ts";
import {
	DSH_EXTERNAL_AGENT_ROW_ID,
	DSH_HOME_DIR_NAME,
	DSH_OVERLAY_NAME,
	DSH_OVERLAY_HEADER,
	dshCompositionWarnings,
	dshOverlayContent,
	dshOverlayPath,
	dshSharedHome,
	ensureDshLaunch,
	prepareDshLaunch,
	resetDshCompositionGuard,
} from "../src/dsh-launch.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";

const TMP_BASE = "/Users/tomcat/dsh-work/dsh-external-agent/.dev/test-tmp";
mkdirSync(TMP_BASE, { recursive: true });
const TMP_ROOT = mkdtempSync(path.join(TMP_BASE, "c2-"));
writeFileSync(path.join(TMP_ROOT, "package.json"), "{\"type\":\"commonjs\"}\n");

const savedEnv = {
	HOME: process.env.HOME,
	DSH_HOME: process.env.DSH_HOME,
	PATH: process.env.PATH,
	DSH_EXTERNAL_AGENT_CHILD: process.env.DSH_EXTERNAL_AGENT_CHILD,
};

process.env.HOME = path.join(TMP_ROOT, "host-home");
process.env.DSH_HOME = path.join(TMP_ROOT, "ambient-dsh-home");
mkdirSync(process.env.HOME, { recursive: true });

const caseDirs = new Set<string>();
function makeCaseDir(label: string): string {
	const dir = mkdtempSync(path.join(TMP_ROOT, `${label}-`));
	caseDirs.add(dir);
	return dir;
}

function cleanupCaseDirs(): void {
	for (const dir of caseDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			/* already removed */
		}
		caseDirs.delete(dir);
	}
}

beforeEach(() => {
	resetDshCompositionGuard();
});

afterEach(() => {
	cleanupCaseDirs();
	resetDshCompositionGuard();
});

after(() => {
	cleanupCaseDirs();
	for (const [key, value] of Object.entries(savedEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(TMP_ROOT, { recursive: true, force: true });
});

function assertInsideWorktreeTemp(target: string): void {
	const resolved = path.resolve(target);
	const rootResolved = path.resolve(TMP_ROOT);
	assert.ok(
		rootResolved.startsWith(`${path.resolve(TMP_BASE)}${path.sep}c2-`) &&
			(resolved === rootResolved || resolved.startsWith(`${rootResolved}${path.sep}`)),
		`expected ${target} inside our c2-* test dir under ${TMP_BASE}`,
	);
}

function installFakeDsh(dir: string): string {
	const binDir = path.join(dir, "bin");
	mkdirSync(binDir, { recursive: true });
	const bin = path.join(binDir, "dsh");
	const script = `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv.includes("--dump-config")) {
  const overlay = argv[argv.lastIndexOf("--patch") + 1];
  const out =
    "# == base, patched by " + overlay + "\\n" +
    "- id: permission\\n  config:\\n    presets:\\n" +
    "      read-only:\\n        sandbox: read-only\\n        approval: ask\\n" +
    "      workspace-write:\\n        sandbox: workspace-write\\n        approval: ask\\n" +
    "      danger-full-access:\\n        sandbox: danger-full-access\\n        approval: never\\n" +
    "    defaultPreset: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'\\n" +
    "- id: sandbox-policy\\n  config:\\n    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'\\n" +
    "- id: approval\\n  config:\\n    policy: !!js process.env.DSH_PERMISSION_MODE === 'danger-full-access' ? 'never' : 'ask'\\n";
  process.stdout.write(out);
}
process.exit(0);
`;
	writeFileSync(bin, script, { mode: 0o755 });
	chmodSync(bin, 0o755);
	process.env.PATH = `${binDir}${path.delimiter}${savedEnv.PATH ?? ""}`;
	return bin;
}

test("overlay path helpers are pure, explicit-homeDir friendly and never named after pi-external-agent", () => {
	assertInsideWorktreeTemp(TMP_ROOT);
	assert.equal(DSH_OVERLAY_NAME, "cordis.patch.dsh-external-agent.yml");
	assert.notEqual(DSH_OVERLAY_NAME, "cordis.patch.pi-external-agent.yml");
	assert.equal(DSH_HOME_DIR_NAME, ".dsh");
	assert.equal(DSH_EXTERNAL_AGENT_ROW_ID, "external-agent");

	const explicitHome = path.join(makeCaseDir("pure-home"), ".dsh");
	const expected = path.join(explicitHome, "cordis.patch.dsh-external-agent.yml");
	assert.equal(dshOverlayPath(explicitHome), expected);
	assert.equal(existsSync(expected), false, "pure path helper must not touch the filesystem");

	// Ambient DSH_HOME must not divert the default overlay from the home child dsh resolves
	// after its DSH_HOME tombstone (dshSharedHome uses homedir(), which follows HOME).
	process.env.DSH_HOME = path.join(TMP_ROOT, "other-ambient-dsh-home");
	assert.equal(dshSharedHome(), path.join(process.env.HOME!, ".dsh"));
	const ensured = ensureDshLaunch();
	assert.equal(ensured.ok, true);
	if (ensured.ok) {
		assert.equal(ensured.overlay, path.join(process.env.HOME!, ".dsh", DSH_OVERLAY_NAME));
		assertInsideWorktreeTemp(ensured.overlay);
		assert.equal(existsSync(path.join(process.env.DSH_HOME!, DSH_OVERLAY_NAME)), false);
	}
});

test("ensureDshLaunch writes combined permission + non-insert external-agent disable YAML and preserves pi's file", () => {
	const root = makeCaseDir("overlay-yaml");
	const homeDir = path.join(root, DSH_HOME_DIR_NAME);
	mkdirSync(homeDir, { recursive: true });

	const piOverlay = path.join(homeDir, "cordis.patch.pi-external-agent.yml");
	const piSentinel = "- id: permission\n  config:\n    defaultPreset: 'pi-owned-sentinel'\n";
	writeFileSync(piOverlay, piSentinel);
	const piMtimeBefore = lstatSync(piOverlay).mtimeMs;

	const targetForSymlink = path.join(root, "symlink-target.yml");
	writeFileSync(targetForSymlink, "do not overwrite target\n");
	const ourOverlayPath = dshOverlayPath(homeDir);
	symlinkSync(targetForSymlink, ourOverlayPath);

	const result = ensureDshLaunch({ homeDir });
	assert.equal(result.ok, true);
	if (!result.ok) return;
	assert.equal(result.overlay, ourOverlayPath);
	assertInsideWorktreeTemp(result.overlay);
	assert.equal(lstatSync(ourOverlayPath).isSymbolicLink(), false, "symlink at our path must be replaced, not followed");
	assert.equal(readFileSync(targetForSymlink, "utf8"), "do not overwrite target\n");

	// pi-external-agent's overlay is never touched.
	assert.equal(readFileSync(piOverlay, "utf8"), piSentinel);
	assert.equal(lstatSync(piOverlay).mtimeMs, piMtimeBefore);

	const text = readFileSync(ourOverlayPath, "utf8");
	assert.equal(text, dshOverlayContent());
	assert.ok(text.startsWith(DSH_OVERLAY_HEADER));
	assert.match(text, /^# Written by dsh-external-agent/m);
	assert.match(text, /defaultPreset: !!js process\.env\.DSH_PERMISSION_MODE \?\? 'workspace-write'/);
	assert.match(text, /- id: external-agent\n  disabled: true\n$/);
	const permissionAt = text.indexOf("- id: permission");
	const disableAt = text.indexOf("- id: external-agent");
	assert.ok(permissionAt >= 0 && disableAt > permissionAt, "permission item comes first, disable item last");
	const disableBlock = text.slice(disableAt);
	assert.doesNotMatch(disableBlock, /\bname:/);
	assert.doesNotMatch(disableBlock, /\binsert:/);

	// yaml's parse with logLevel silent tolerates the unknown !!js tag (returns its source string).
	const doc = parse(text, { logLevel: "silent" }) as Array<Record<string, any>>;
	assert.ok(Array.isArray(doc));
	assert.equal(doc.length, 2);
	assert.equal(doc[0].id, "permission");
	assert.deepEqual(doc[0].config.presets, {
		"read-only": { sandbox: "read-only", approval: "ask" },
		"workspace-write": { sandbox: "workspace-write", approval: "ask" },
		"danger-full-access": { sandbox: "danger-full-access", approval: "never" },
	});
	assert.equal(typeof doc[0].config.defaultPreset, "string");
	assert.match(doc[0].config.defaultPreset, /process\.env\.DSH_PERMISSION_MODE/);
	assert.deepEqual(doc[1], { id: "external-agent", disabled: true });
	assert.equal(Object.keys(doc[1]).join(","), "id,disabled");

	// Idempotent on second call.
	assert.equal(ensureDshLaunch({ homeDir }).ok, true);
	assert.equal(readFileSync(ourOverlayPath, "utf8"), text);
});

test("dsh one-shot AdapterDispatch.env carries child marker, per-mode tier and DSH_HOME tombstone without mutating host", () => {
	const fixture = makeCaseDir("oneshot-env");
	installFakeDsh(fixture);
	const home = path.join(fixture, "user-home");
	mkdirSync(home, { recursive: true });
	process.env.HOME = home;
	process.env.DSH_HOME = path.join(fixture, "ambient-dsh-home");

	const hostChildMarkerBefore = process.env.DSH_EXTERNAL_AGENT_CHILD;
	const hostDshHomeBefore = process.env.DSH_HOME;
	const modes: Array<[Mode, string]> = [
		["readonly", "read-only"],
		["write", "workspace-write"],
		["yolo", "danger-full-access"],
	];
	try {
		for (const [mode, expectedTier] of modes) {
			assert.equal(dshPermissionMode(mode), expectedTier);
			const dispatch = ADAPTERS.dsh.buildDispatch({ task: "do a task", cwd: fixture, mode });
			assert.equal(dispatch.refusal, undefined);
			assert.equal(dispatch.warning, undefined);
			const env = dispatch.env!;
			assert.equal(env.DSH_PERMISSION_MODE, expectedTier);
			assert.equal(env.DSH_EXTERNAL_AGENT_CHILD, "1");
			assert.equal(env.DSH_TELEMETRY_DISABLED, "1");
			assert.equal(Object.prototype.hasOwnProperty.call(env, "DSH_HOME"), true);
			assert.equal(env.DSH_HOME, undefined);

			const merged = mergeSpawnEnv(
				{ ...process.env, DSH_HOME: "/should/be/deleted/.dsh", DSH_EXTERNAL_AGENT_CHILD: "0" },
				env,
			);
			assert.equal("DSH_HOME" in merged, false, "merged env must delete DSH_HOME via tombstone");
			assert.equal(merged.DSH_EXTERNAL_AGENT_CHILD, "1");
			assert.equal(merged.DSH_PERMISSION_MODE, expectedTier);
			assert.ok(merged.PATH);

			const argv = dispatch.argv;
			const patchPositions = argv.map((v, i) => (v === "--patch" ? i : -1)).filter((i) => i >= 0);
			assert.equal(patchPositions.length, 1);
			const lastPatch = patchPositions[patchPositions.length - 1];
			assert.equal(argv[lastPatch + 1], dshOverlayPath(path.join(home, ".dsh")));
			assert.equal(path.isAbsolute(argv[lastPatch + 1]), true);
			assert.ok(lastPatch < dispatch.promptArgIndex, "launcher --patch must precede task prompt");
			assert.equal(argv[dispatch.promptArgIndex], "do a task");
		}
		assert.equal(process.env.DSH_EXTERNAL_AGENT_CHILD, hostChildMarkerBefore, "host DSH_EXTERNAL_AGENT_CHILD untouched");
		assert.equal(process.env.DSH_HOME, hostDshHomeBefore, "host DSH_HOME untouched");

		// Non-dsh adapters never inject our dsh child marker on their own.
		for (const id of AGENT_IDS.filter((agent) => agent !== "dsh")) {
			const adapter = ADAPTERS[id];
			const dispatch = adapter.buildDispatch({ task: "t", cwd: fixture, mode: adapter.defaultMode });
			assert.equal(dispatch.env?.DSH_EXTERNAL_AGENT_CHILD, undefined, `${id} must not set DSH_EXTERNAL_AGENT_CHILD`);
		}
	} finally {
		process.env.HOME = savedEnv.HOME!;
		process.env.PATH = savedEnv.PATH!;
	}
});

test("dsh persistent driver argv places our overlay at the final --patch with launcher flags before any app args", () => {
	const home = path.join(makeCaseDir("acp-argv"), "user-home");
	mkdirSync(home, { recursive: true });
	const prevHome = process.env.HOME;
	process.env.HOME = home;
	try {
		const driver = SESSION_DRIVERS.dsh!();
		const argv = driver.buildArgv({ task: "must stay on protocol", cwd: home, mode: "readonly" });
		assert.deepEqual(argv, ["--profile", "acp", "--patch", dshOverlayPath(path.join(home, ".dsh"))]);
		const patchIdx = argv.lastIndexOf("--patch");
		assert.equal(patchIdx, argv.indexOf("--patch"));
		assert.equal(patchIdx + 2, argv.length, "nothing follows our --patch <overlay> in child dsh ACP argv");
		assert.equal(path.isAbsolute(argv[patchIdx + 1]), true);
		assert.equal(argv.includes("must stay on protocol"), false);
	} finally {
		if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
	}
});

test("prepareDshLaunch honors explicit homeDir options and writes combined overlay there only", () => {
	const explicitHome = path.join(makeCaseDir("prepare-home"), "custom-dsh-home");
	const fixture = makeCaseDir("prepare-probe");
	installFakeDsh(fixture);
	resetDshCompositionGuard();
	try {
		const res = prepareDshLaunch("acp", "readonly", { homeDir: explicitHome });
		assert.equal(res.ok, true, res.ok === false ? res.reason : "");
		if (res.ok) {
			assert.equal(res.overlay, path.join(explicitHome, DSH_OVERLAY_NAME));
			assertInsideWorktreeTemp(res.overlay);
			assert.match(readFileSync(res.overlay, "utf8"), /- id: external-agent\n  disabled: true/);
			assert.equal(existsSync(path.join(explicitHome, "cordis.patch.pi-external-agent.yml")), false);
		}
	} finally {
		process.env.PATH = savedEnv.PATH!;
	}
});

function findDshBinary(): string | undefined {
	const result = spawnSync("dsh", ["--version"], {
		encoding: "utf8",
		timeout: 15_000,
		killSignal: "SIGKILL",
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (result.error || result.status !== 0) return undefined;
	return "dsh";
}

test("real dsh --dump-config (offline) accepts overlay, disables external-agent last, and warns harmlessly when absent", { timeout: 120_000 }, (t) => {
	const dshBin = findDshBinary();
	if (!dshBin) {
		t.skip("dsh binary not found on PATH");
		return;
	}
	const version = spawnSync(dshBin, ["--version"], { encoding: "utf8", timeout: 15_000 }).stdout.trim();

	// Case A: external-agent row inserted by home patch and enabled by an earlier --patch;
	// our overlay passed LAST must win with disabled: true.
	const caseA = makeCaseDir("real-dsh-A");
	try {
		assertInsideWorktreeTemp(caseA);
		const dshHome = path.join(caseA, "dsh-home");
		mkdirSync(dshHome, { recursive: true });
		writeFileSync(
			path.join(dshHome, "cordis.patch.yml"),
			"- insert:\n    - id: external-agent\n      name: dsh-external-agent\n",
		);
		const earlier = path.join(caseA, "earlier-enable.yml");
		writeFileSync(earlier, "- id: external-agent\n  disabled: false\n");
		const launch = ensureDshLaunch({ homeDir: dshHome });
		assert.equal(launch.ok, true);
		if (!launch.ok) return;

		const argv = ["--profile", "headless", "--patch", earlier, "--patch", launch.overlay, "--dump-config"];
		const lastPatchFlag = argv.lastIndexOf("--patch");
		assert.equal(argv[lastPatchFlag + 1], launch.overlay);

		const res = spawnSync(dshBin, argv, {
			env: {
				...process.env,
				HOME: path.join(caseA, "os-home"),
				DSH_HOME: dshHome,
				DSH_EXTERNAL_AGENT_CHILD: "1",
				DSH_PERMISSION_MODE: "workspace-write",
			},
			encoding: "utf8",
			timeout: 60_000,
			killSignal: "SIGKILL",
			stdio: ["ignore", "pipe", "pipe"],
		});
		assert.equal(res.error, undefined);
		assert.equal(res.status, 0, `dsh ${version} --dump-config failed: ${res.stderr}\n${res.stdout.slice(0, 500)}`);
		assert.doesNotMatch(res.stderr, /entry "external-agent" not found/, "row was inserted, so disable should match it");

		const rows = parse(res.stdout, { logLevel: "silent" }) as Array<Record<string, any>>;
		assert.ok(Array.isArray(rows), "dump-config output must parse as a YAML sequence");
		const ea = rows.find((row) => row && row.id === "external-agent");
		assert.ok(ea, "external-agent row must appear in dump (disabled rows stay visible in config dump)");
		assert.equal(ea.disabled, true, "our last --patch overlay must set external-agent disabled: true");
		assert.equal(ea.name, "dsh-external-agent", "name from insertion must survive non-insert patch (name omitted)");

		const permission = rows.find((row) => row && row.id === "permission");
		assert.ok(permission, "permission row present");
		assert.match(String(permission.config?.defaultPreset), /DSH_PERMISSION_MODE/);
		for (const preset of ["read-only", "workspace-write", "danger-full-access"]) {
			assert.ok(permission.config?.presets?.[preset], `preset ${preset} present`);
		}

		// dsh's own "# ... patched by <a>, <b>" comment lists earlier.yml before our overlay.
		const lines = res.stdout.split("\n");
		const eaLine = lines.findIndex((line) => line.trim() === "- id: external-agent");
		assert.ok(eaLine > 0);
		const commentLine = lines[eaLine - 1] ?? "";
		assert.ok(commentLine.includes("#") && commentLine.includes("patched by"), commentLine);
		const earlierInComment = commentLine.indexOf(earlier);
		const oursInComment = commentLine.indexOf(launch.overlay);
		assert.ok(earlierInComment !== -1 && oursInComment > earlierInComment, commentLine);

		// Our composition anchor parser agrees with the real 0.4.0-rc.2 dump (no permission findings).
		assert.deepEqual(dshCompositionWarnings({ overlay: launch.overlay, profile: "headless", run: () => ({ ok: true, dump: res.stdout }) }), []);

		// Case B: profile/home without external-agent row — non-insert patch warns and skips harmlessly.
		const caseB = makeCaseDir("real-dsh-B");
		try {
			const dshHomeB = path.join(caseB, "dsh-home");
			mkdirSync(dshHomeB, { recursive: true });
			const launchB = ensureDshLaunch({ homeDir: dshHomeB });
			assert.equal(launchB.ok, true);
			if (!launchB.ok) return;
			const resB = spawnSync(dshBin, ["--profile", "headless", "--patch", launchB.overlay, "--dump-config"], {
				env: {
					...process.env,
					HOME: path.join(caseB, "os-home"),
					DSH_HOME: dshHomeB,
					DSH_EXTERNAL_AGENT_CHILD: "1",
					DSH_PERMISSION_MODE: "read-only",
				},
				encoding: "utf8",
				timeout: 60_000,
				killSignal: "SIGKILL",
				stdio: ["ignore", "pipe", "pipe"],
			});
			assert.equal(resB.error, undefined);
			assert.equal(resB.status, 0, `dsh ${version} --dump-config without row failed: ${resB.stderr}`);
			assert.match(resB.stderr, /patch: entry "external-agent" not found/);
			const rowsB = parse(resB.stdout, { logLevel: "silent" }) as Array<Record<string, any>>;
			assert.ok(Array.isArray(rowsB));
			assert.equal(rowsB.some((row) => row && row.id === "external-agent"), false);
			const permB = rowsB.find((row) => row && row.id === "permission");
			assert.ok(permB && permB.config?.presets && String(permB.config.defaultPreset).includes("DSH_PERMISSION_MODE"));
			assert.deepEqual(dshCompositionWarnings({ overlay: launchB.overlay, profile: "headless", run: () => ({ ok: true, dump: resB.stdout }) }), []);

			// All temp overlay & DSH_HOME paths used here live inside .dev/test-tmp/c2-*.
			assertInsideWorktreeTemp(dshHome);
			assertInsideWorktreeTemp(dshHomeB);
			assert.ok(launch.overlay.startsWith(TMP_ROOT + path.sep));
			assert.ok(launchB.overlay.startsWith(TMP_ROOT + path.sep));
			console.log(`[driver-dsh-launch] verified real ${dshBin} version ${version} --dump-config exit=0 (present: disabled=true; absent: harmless warn, anchor warnings=0)`);
		} finally {
			// spawnSync already waited for process exit (SIGKILL backstop on timeout).
			rmSync(caseB, { recursive: true, force: true });
			caseDirs.delete(caseB);
		}
	} finally {
		rmSync(caseA, { recursive: true, force: true });
		caseDirs.delete(caseA);
	}
});

test("CodeBuddy readonly hook path resolves from src/ and lib/ locations and exists on disk", () => {
	const fromTest = fileURLToPath(new URL("../hooks/codebuddy-readonly.js", import.meta.url));
	const fromSrcAdapter = fileURLToPath(new URL("../hooks/codebuddy-readonly.js", new URL("../src/adapters.ts", import.meta.url)));
	const fromBundledLib = fileURLToPath(new URL("../hooks/codebuddy-readonly.js", new URL("file:///pkg/lib/index.js")));
	assert.equal(fromSrcAdapter, fromTest);
	assert.equal(fromBundledLib, "/pkg/hooks/codebuddy-readonly.js");
	assert.equal(path.basename(fromTest), "codebuddy-readonly.js");
	assert.equal(existsSync(fromTest), true, `hook must exist on disk at ${fromTest}`);
	assert.equal(existsSync(fromSrcAdapter), true);

	const settings = JSON.parse(buildReadonlySettings());
	const command: string = settings.hooks.PreToolUse[0].hooks[0].command;
	const configured = command.slice(`node '`.length, -1).replace(/'\\''/g, "'");
	assert.equal(configured, fromTest);
	assert.equal(existsSync(configured), true);
	const out = execFileSync("node", [configured], {
		input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/x" } }),
		encoding: "utf8",
	});
	assert.equal(JSON.parse(out).hookSpecificOutput.permissionDecision, "allow");
});
