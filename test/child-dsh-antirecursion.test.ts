import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { mergeSpawnEnv, dshPermissionMode } from "../src/adapters.ts";
import {
	DSH_EXTERNAL_AGENT_ROW_ID,
	dshCompositionWarnings,
	dshOverlayContent,
	dshOverlayPath,
	ensureDshLaunch,
	resetDshCompositionGuard,
} from "../src/dsh-launch.ts";

const TMP_BASE = path.join(process.cwd(), ".dev", "test-tmp");

interface ParsedRow {
	id?: string;
	disabled?: boolean;
	name?: string;
	insert?: unknown;
	config?: Record<string, unknown>;
}

/** Parse our overlay with `!!js` retained as a plain marker object so assertions stay structural. */
function parseOverlayRows(): ParsedRow[] {
	const doc = YAML.parseDocument(dshOverlayContent(), {
		customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (source: string) => ({ __js: source }) }],
	});
	assert.deepEqual(doc.errors, [], "overlay YAML must parse with zero errors");
	return doc.toJS() as ParsedRow[];
}

test("child dsh overlay pins the three tiers, env-driven defaultPreset, and external-agent disable as final row", () => {
	const rows = parseOverlayRows();
	assert.equal(rows.length, 2);
	assert.equal(rows[0].id, "permission");
	assert.deepEqual(rows[0].config?.presets, {
		"read-only": { sandbox: "read-only", approval: "ask" },
		"workspace-write": { sandbox: "workspace-write", approval: "ask" },
		"danger-full-access": { sandbox: "danger-full-access", approval: "never" },
	});
	const defaultPreset = rows[0].config?.defaultPreset as { __js?: string };
	assert.match(defaultPreset.__js ?? "", /process\.env\.DSH_PERMISSION_MODE/);

	const last = rows[rows.length - 1];
	assert.equal(last.id, DSH_EXTERNAL_AGENT_ROW_ID);
	assert.equal(last.id, "external-agent");
	assert.equal(last.disabled, true);
	assert.equal(last.insert, undefined, "disable entry must not use insert");
	assert.equal(last.name, undefined, "disable entry patches by id without a name guard");
});

test("ensureDshLaunch in explicit homeDir replaces a hostile symlink, leaves pi overlay untouched, and never writes elsewhere", () => {
	const root = path.join(TMP_BASE, `child-dsh-overlay-${process.pid}-${Date.now()}`);
	mkdirSync(root, { recursive: true });
	try {
		const piOverlay = path.join(root, "cordis.patch.pi-external-agent.yml");
		writeFileSync(piOverlay, "- id: permission\n  config: {defaultPreset: pi-owned}\n");
		const piBefore = readFileSync(piOverlay, "utf8");

		const sentinelTarget = path.join(root, "sentinel-must-not-be-followed.yml");
		writeFileSync(sentinelTarget, "sentinel");
		const ourOverlay = dshOverlayPath(root);
		symlinkSync(sentinelTarget, ourOverlay);

		const first = ensureDshLaunch({ homeDir: root });
		assert.deepEqual(first, { ok: true, overlay: ourOverlay });
		assert.equal(lstatSync(ourOverlay).isSymbolicLink(), false, "overlay symlink itself is replaced");
		assert.equal(readFileSync(sentinelTarget, "utf8"), "sentinel", "symlink target is never overwritten");
		assert.equal(readFileSync(ourOverlay, "utf8"), dshOverlayContent());
		assert.equal(readFileSync(piOverlay, "utf8"), piBefore, "pi-external-agent overlay is never modified");

		// Hand edits are restored on the next ensure, without touching sibling files.
		writeFileSync(ourOverlay, "hand-edit");
		ensureDshLaunch({ homeDir: root });
		assert.equal(readFileSync(ourOverlay, "utf8"), dshOverlayContent());
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

function dumpFixture(permissionWinner: string, permissionExtra = ""): string {
	return [
		"# == @deepseek-ai/dsh-base, patched by " + permissionWinner,
		"- id: permission",
		"  name: '@deepseek-ai/dsh-permission-presets'",
		"  config:",
		"    presets:",
		"      read-only:",
		"        sandbox: read-only",
		"        approval: ask",
		"      workspace-write:",
		"        sandbox: workspace-write",
		"        approval: ask",
		"      danger-full-access:",
		"        sandbox: danger-full-access",
		"        approval: never",
		"    defaultPreset: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
		permissionExtra,
		"- id: sandbox-policy",
		"  config:",
		"    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
		"- id: approval",
		"  config:",
		"    policy: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
	].join("\n");
}

test("composition anchor passes a clean overlay-last dump and flags a clobbered permission/env-hook row", () => {
	resetDshCompositionGuard();
	const overlay = dshOverlayPath(path.join(TMP_BASE, "unused-home"));
	const clean = dshCompositionWarnings({
		overlay,
		profile: "acp",
		run: () => ({ ok: true, dump: dumpFixture(overlay) }),
	});
	assert.deepEqual(clean, []);

	const clobberedPreset = dumpFixture(overlay, "").replace(
		"    defaultPreset: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
		"    defaultPreset: workspace-write",
	);
	const presetWarnings = dshCompositionWarnings({
		overlay,
		profile: "acp",
		run: () => ({ ok: true, dump: clobberedPreset }),
	});
	assert.equal(presetWarnings.length, 1);
	assert.match(presetWarnings[0], /defaultPreset/);
	assert.match(presetWarnings[0], /DSH_PERMISSION_MODE/);

	const clobberedSandbox = dumpFixture(overlay)
		.replace("- id: sandbox-policy\n  config:\n    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'", "- id: sandbox-policy\n  config:\n    mode: danger-full-access");
	const sandboxWarnings = dshCompositionWarnings({
		overlay,
		profile: "acp",
		run: () => ({ ok: true, dump: clobberedSandbox }),
	});
	assert.equal(sandboxWarnings.length, 1);
	assert.match(sandboxWarnings[0], /sandbox-policy/);
});

test("mergeSpawnEnv carries child marker, tier and host KIMI_CODING_API_KEY while tombstoning DSH_HOME immutably", () => {
	const dshPrepareEnv = {
		DSH_PERMISSION_MODE: dshPermissionMode("readonly"),
		DSH_EXTERNAL_AGENT_CHILD: "1",
		DSH_TELEMETRY_DISABLED: "1",
		DSH_HOME: undefined,
	};
	const base: NodeJS.ProcessEnv = {
		PATH: "/usr/bin",
		DSH_HOME: "/ambient/other-home",
		DSH_EXTERNAL_AGENT_CHILD: "0",
		dsh_permission_mode: "danger-full-access",
		KIMI_CODING_API_KEY: "secret-inherited-key",
	};
	const snapshot = { ...base };
	const merged = mergeSpawnEnv(base, dshPrepareEnv);
	assert.deepEqual(base, snapshot, "base environment object is never mutated");
	assert.equal(merged.DSH_HOME, undefined, "ambient DSH_HOME is deleted");
	assert.equal(merged.dsh_permission_mode, undefined, "case-variant permission key is replaced");
	assert.equal(merged.DSH_PERMISSION_MODE, "read-only");
	assert.equal(merged.DSH_EXTERNAL_AGENT_CHILD, "1");
	assert.equal(merged.KIMI_CODING_API_KEY, "secret-inherited-key", "KIMI_CODING_API_KEY propagates to child dsh");

	const writeMerged = mergeSpawnEnv(base, { ...dshPrepareEnv, DSH_PERMISSION_MODE: dshPermissionMode("write") });
	assert.equal(writeMerged.DSH_PERMISSION_MODE, "workspace-write");
	assert.equal(dshPermissionMode("yolo"), "danger-full-access");
	const neverWrittenHome = path.join(TMP_BASE, "dsh-overlay-pure-path-never-written");
	assert.equal(dshOverlayPath(neverWrittenHome), path.join(neverWrittenHome, "cordis.patch.dsh-external-agent.yml"));
	assert.equal(existsSync(neverWrittenHome), false, "dshOverlayPath is a pure path function");
});
