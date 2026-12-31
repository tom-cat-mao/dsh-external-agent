import * as path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADAPTERS } from "../src/adapters.ts";
import { SESSION_DRIVERS, type TurnOutcome } from "../src/drivers/index.ts";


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
const CLOSED_STDIN_MOCK = `#!/usr/bin/env node
const fs = require("node:fs");
fs.closeSync(0);
process.stdout.write(JSON.stringify({type:"system",subtype:"init",permissionMode:"dontAsk",qodercli_version:"1.2.7"}) + "\\n");
// Trigger a driver stdin write after fd 0 was closed so the pipe reports EPIPE.
process.stdout.write(JSON.stringify({type:"control_request",request_id:"stdin-probe",request:{subtype:"can_use_tool",tool_name:"Read",input:{}}}) + "\\n");
setInterval(() => {}, 1000);
`;

test("persistent stdin failure fails the task and reaps the otherwise-live process", { timeout: 10_000 }, async () => {
	const dir = mkdtempSync(join(TMP_ROOT, "pi-external-stdin-"));
	const executable = join(dir, "mock-qoder.cjs");
	writeFileSync(executable, CLOSED_STDIN_MOCK, { mode: 0o755 });
	const originalBin = ADAPTERS.qoder.bin;
	ADAPTERS.qoder.bin = executable;
	const driver = SESSION_DRIVERS.qoder!();
	const turns: TurnOutcome[] = [];
	driver.onTurnEnd((outcome) => turns.push(outcome));
	const exit = new Promise<void>((resolve) => driver.onExit(() => resolve()));
	const timeout = setTimeout(() => driver.kill(), 6_000);
	try {
		await driver.start({ task: "mock input only", cwd: dir, mode: "readonly" }).catch(() => undefined);
		await exit;
		assert.equal(driver.alive, false);
		assert.match((driver as any).spawnError ?? "", /stdin:.*(?:EPIPE|closed|destroyed)/i);
		assert.equal(turns.every((turn) => turn.status === "failed"), true);
		await assert.rejects(driver.followUp("cannot be sent"), /gone|exited/i);
		assert.equal((await driver.steer("cannot be sent")).accepted, false);
	} finally {
		clearTimeout(timeout);
		driver.kill();
		ADAPTERS.qoder.bin = originalBin;
	}
});
