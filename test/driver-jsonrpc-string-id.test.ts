import * as path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { JsonRpcConnection } from "../src/drivers/base.ts";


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
class MemoryJsonRpc extends JsonRpcConnection {
	readonly sent: any[] = [];

	protected override writeLine(obj: unknown): void {
		this.sent.push(obj);
	}

	feed(obj: unknown): void {
		this.handleLine(JSON.stringify(obj));
	}
}

test("JSON-RPC string-id server requests reach requestCbs and can be answered", () => {
	const conn = new MemoryJsonRpc();
	const requests: any[] = [];
	const notifications: string[] = [];
	conn.onRequest((msg) => requests.push(msg));
	conn.onNotification((method) => notifications.push(method));

	conn.feed({ jsonrpc: "2.0", id: "srv-uuid-1", method: "session/request_permission", params: { sessionId: "s1" } });
	assert.equal(requests.length, 1);
	assert.equal(requests[0].id, "srv-uuid-1");

	conn.respond("srv-uuid-1", { outcome: { outcome: "cancelled" } });
	assert.deepEqual(conn.sent.at(-1), { jsonrpc: "2.0", id: "srv-uuid-1", result: { outcome: { outcome: "cancelled" } } });

	conn.respondError("srv-uuid-2", "unsupported client request", -32601);
	assert.deepEqual(conn.sent.at(-1), { jsonrpc: "2.0", id: "srv-uuid-2", error: { code: -32601, message: "unsupported client request" } });

	conn.feed({ jsonrpc: "2.0", method: "session/update", params: {} });
	assert.deepEqual(notifications, ["session/update"]);
	assert.equal(requests.length, 1);
});

test("JSON-RPC error with string data surfaces details in rejection message", async () => {
	const conn = new MemoryJsonRpc();
	const pending = conn.request("session/steer", {}, 1000);
	const id = conn.sent.at(-1).id;
	conn.feed({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params", data: "Missing or empty contentBlocks array" } });
	await assert.rejects(pending, /Invalid params — Missing or empty contentBlocks array/);
});

test("method-first routing keeps colliding incoming request ids separate from client pending ids", async () => {
	const conn = new MemoryJsonRpc();
	const requests: any[] = [];
	conn.onRequest((msg) => requests.push(msg));

	const pending = conn.request("turn/start", { hello: true }, 1000);
	assert.equal(conn.sent.at(-1).id, 1);

	conn.feed({ jsonrpc: "2.0", id: 1, method: "session/request_permission", params: {} });
	assert.equal(requests.length, 1, "incoming request with id 1 must not resolve pending client id 1");

	conn.feed({ jsonrpc: "2.0", id: 1, result: { turn: { id: "t1" } } });
	assert.deepEqual(await pending, { turn: { id: "t1" } });
});
