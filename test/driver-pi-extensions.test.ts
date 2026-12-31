import * as path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	ADAPTERS,
	isPiLocalExtensionSource,
	normalizePiExtensions,
	piExtensionEntriesError,
	piExtensionFlags,
	piExtensionPolicySuffix,
	piStderrErrorLine,
} from "../src/adapters.ts";
import { PiRpcDriver } from "../src/drivers/pi-rpc.ts";
import { SESSION_DRIVERS } from "../src/drivers/index.ts";


import * as __path from "node:path";
import { after as __after, afterEach as __afterEach, beforeEach as __beforeEach } from "node:test";
import { mkdirSync as __mkdirSync, mkdtempSync as __mkdtempSync, readdirSync as __readdirSync, rmSync as __rmSync, writeFileSync as __writeFileSync } from "node:fs";

const __TMP_BASE = path.join(process.cwd(), ".dev", "test-tmp");
__mkdirSync(__TMP_BASE, { recursive: true });
const TMP_ROOT = __mkdtempSync(__path.join(__TMP_BASE, "c2-"));
__writeFileSync(__path.join(TMP_ROOT, "package.json"), "{\"type\":\"commonjs\"}\n");
const __savedHome = process.env.HOME;
const __savedDshHome = process.env.DSH_HOME;
process.env.HOME = __path.join(TMP_ROOT, "process-home");
process.env.DSH_HOME = __path.join(TMP_ROOT, "process-dsh-home");
__mkdirSync(process.env.HOME, { recursive: true });
__beforeEach(() => {
	__mkdirSync(TMP_ROOT, { recursive: true });
	__writeFileSync(__path.join(TMP_ROOT, "package.json"), "{\"type\":\"commonjs\"}\n");
	__mkdirSync(process.env.HOME!, { recursive: true });
});
__afterEach(() => {
	for (const entry of __readdirSync(TMP_ROOT)) {
		if (entry === "process-home" || entry === "process-dsh-home" || entry === "package.json") continue;
		try { __rmSync(__path.join(TMP_ROOT, entry), { recursive: true, force: true }); } catch { /* already removed */ }
	}
});
__after(() => {
	if (__savedHome === undefined) delete process.env.HOME; else process.env.HOME = __savedHome;
	if (__savedDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = __savedDshHome;
	__rmSync(TMP_ROOT, { recursive: true, force: true });
});
function countFlag(argv: readonly string[], flag: string): number {
	return argv.filter((entry) => entry === flag).length;
}

test("pi defaults keep --no-extensions on session and one-shot argv", () => {
	const sessionArgv = new PiRpcDriver().buildArgv({ task: "t", cwd: "/tmp", mode: "write" });
	assert.deepEqual(sessionArgv.slice(0, 4), ["--mode", "rpc", "--no-session", "--no-extensions"]);
	const oneShot = ADAPTERS.pi.buildDispatch({ task: "t", cwd: "/tmp", mode: "write" });
	assert.deepEqual(oneShot.argv.slice(0, 4), ["--mode", "json", "--no-session", "--no-extensions"]);
});

test("pi noExtensions:false omits --no-extensions and adds no -e flags", () => {
	const sessionArgv = new PiRpcDriver().buildArgv({ task: "t", cwd: "/tmp", mode: "write", noExtensions: false });
	assert.equal(countFlag(sessionArgv, "--no-extensions"), 0);
	assert.equal(countFlag(sessionArgv, "-e"), 0);
	const oneShot = ADAPTERS.pi.buildDispatch({ task: "t", cwd: "/tmp", mode: "write", noExtensions: false });
	assert.equal(countFlag(oneShot.argv, "--no-extensions"), 0);
	assert.equal(countFlag(oneShot.argv, "-e"), 0);
	assert.match(oneShot.effectivePolicy ?? "", /default pi extensions enabled/);
});

test("pi explicit extensions emit ordered trimmed deduped -e flags, with and without --no-extensions", () => {
	const extensions = ["/tmp/my ext.ts", "builtin:mcp"];
	const isolated = new PiRpcDriver().buildArgv({ task: "t", cwd: "/tmp", mode: "write", extensions });
	assert.equal(countFlag(isolated, "--no-extensions"), 1);
	const eIndices = isolated.map((entry, index) => (entry === "-e" ? index : -1)).filter((index) => index !== -1);
	assert.equal(eIndices.length, 2);
	assert.deepEqual(isolated.slice(eIndices[0]!, eIndices[0]! + 4), ["-e", extensions[0], "-e", extensions[1]]);

	const deduped = new PiRpcDriver().buildArgv({
		task: "t",
		cwd: "/tmp",
		mode: "write",
		extensions: ["  /tmp/my ext.ts ", "/tmp/my ext.ts", "builtin:mcp"],
	});
	assert.deepEqual(deduped, isolated);

	const full = ADAPTERS.pi.buildDispatch({ task: "t", cwd: "/tmp", mode: "yolo", extensions, noExtensions: false });
	assert.equal(countFlag(full.argv, "--no-extensions"), 0);
	assert.equal(countFlag(full.argv, "-e"), 2);

	const empty = new PiRpcDriver().buildArgv({ task: "t", cwd: "/tmp", mode: "write", extensions: [] });
	assert.deepEqual(empty.slice(0, 4), ["--mode", "rpc", "--no-session", "--no-extensions"]);
	assert.equal(countFlag(empty, "-e"), 0);
});

test("extension policy and sessionPolicy explain --no-extensions with explicit -e and piStderrErrorLine prefers errors", () => {
	assert.equal(
		piExtensionPolicySuffix({}),
		"; --no-extensions (discovery, configured and built-in extensions off)",
	);
	const isolated = piExtensionPolicySuffix({ extensions: ["/tmp/a.ts"] });
	assert.equal(isolated, "; --no-extensions (discovery and built-in extensions off) with explicit -e: /tmp/a.ts");
	assert.match(isolated, /--no-extensions/);
	assert.match(isolated, /explicit -e: \/tmp\/a\.ts$/);
	assert.doesNotMatch(isolated, /default pi extensions enabled/);

	const enabled = piExtensionPolicySuffix({ noExtensions: false, extensions: ["/tmp/a.ts"] });
	assert.equal(enabled, "; default pi extensions enabled (no --no-extensions) plus explicit -e: /tmp/a.ts");
	assert.match(enabled, /default pi extensions enabled/);
	assert.match(enabled, /explicit -e: \/tmp\/a\.ts$/);
	assert.match(piExtensionPolicySuffix({ noExtensions: false }), /default pi extensions enabled/);

	assert.equal(
		piStderrErrorLine("Warning: warn line\nError: Failed to load extension X\nHint: run pi -ne"),
		"Error: Failed to load extension X",
	);
	assert.equal(piStderrErrorLine("npm warn deprecated foo\nplain detail\n"), "plain detail");
	assert.equal(piStderrErrorLine(""), "");
	assert.equal(piStderrErrorLine(`Error: ${"x".repeat(600)}`).length, 500);

	assert.equal(typeof ADAPTERS.pi.sessionPolicy, "function");
	const sessionDefault = ADAPTERS.pi.buildDispatch({ agent: undefined, task: "t", cwd: "/tmp", mode: "write" } as Parameters<typeof ADAPTERS.pi.buildDispatch>[0]);
	assert.match(sessionDefault.effectivePolicy ?? "", /--no-extensions/);
	const sessionRo = ADAPTERS.pi.buildDispatch({ task: "t", cwd: "/tmp", mode: "readonly" });
	assert.match(sessionRo.effectivePolicy ?? "", /read|full|tools/);
	assert.match(sessionRo.effectivePolicy ?? "", /--no-extensions/);
	assert.equal(SESSION_DRIVERS.pi !== undefined, true);
});


test("isPiLocalExtensionSource separates package/git/url/builtin sources from paths", () => {
	for (const entry of ["npm:pkg", " git:github.com/a/b ", "github:o/r", "http://x/y", "https://x/y", "ssh://git@x/y", "builtin:mcp"]) {
		assert.equal(isPiLocalExtensionSource(entry), false, entry);
	}
	for (const entry of ["./ext.ts", "../ext.ts", "/abs/ext.ts", "~/ext.ts", "ext.ts", "C:\\ext.ts"]) {
		assert.equal(isPiLocalExtensionSource(entry), true, entry);
	}
});

test("piExtensionEntriesError validates array shape and safe single-line strings", () => {
	assert.equal(piExtensionEntriesError(undefined), undefined);
	assert.equal(piExtensionEntriesError([]), undefined);
	assert.equal(piExtensionEntriesError(["./a.ts", "npm:pkg", "builtin:x"]), undefined);
	assert.match(piExtensionEntriesError("nope") ?? "", /array/);
	assert.match(piExtensionEntriesError([1]) ?? "", /strings/);
	assert.match(piExtensionEntriesError(["  "]) ?? "", /non-empty/);
	assert.match(piExtensionEntriesError(["a\0b"]) ?? "", /NUL/);
	assert.match(piExtensionEntriesError(["a\nb"]) ?? "", /single-line/);
	assert.match(piExtensionEntriesError(["a\rb"]) ?? "", /single-line/);
});

test("normalizePiExtensions trims, dedupes in order and drops unusable entries", () => {
	assert.equal(normalizePiExtensions(undefined), undefined);
	assert.equal(normalizePiExtensions("x"), undefined);
	assert.equal(normalizePiExtensions([]), undefined);
	assert.equal(normalizePiExtensions([" ", ""]), undefined);
	assert.deepEqual(
		normalizePiExtensions(["  ./a.ts ", "./a.ts", "npm:x", "bad\0x", "bad\ny", 42, "builtin:mcp"]),
		["./a.ts", "npm:x", "builtin:mcp"],
	);
});

test("piExtensionFlags combines --no-extensions default with ordered -e pairs", () => {
	assert.deepEqual(piExtensionFlags(), ["--no-extensions"]);
	assert.deepEqual(piExtensionFlags({}), ["--no-extensions"]);
	assert.deepEqual(piExtensionFlags({ noExtensions: false }), []);
	assert.deepEqual(piExtensionFlags({ extensions: ["/tmp/a.ts", "builtin:m"] }), ["--no-extensions", "-e", "/tmp/a.ts", "-e", "builtin:m"]);
	assert.deepEqual(piExtensionFlags({ noExtensions: false, extensions: ["/tmp/a.ts"] }), ["-e", "/tmp/a.ts"]);
});

test("PiRpcDriver readonly keeps --tools allowlist and explicit -e flags together", () => {
	const driver = new PiRpcDriver();
	const argv = driver.buildArgv({ task: "t", cwd: "/tmp", mode: "readonly", extensions: ["/tmp/my ext.ts"], noExtensions: true });
	assert.deepEqual(argv, ["--mode", "rpc", "--no-session", "--no-extensions", "-e", "/tmp/my ext.ts", "--tools", "read,grep,find,ls"]);
	const yolo = driver.buildArgv({ task: "t", cwd: "/tmp", mode: "yolo", extensions: ["builtin:m"], noExtensions: false });
	assert.deepEqual(yolo, ["--mode", "rpc", "--no-session", "-e", "builtin:m"]);
});
