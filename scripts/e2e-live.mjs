#!/usr/bin/env node
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { stringify } from "yaml";

const HEADLESS_TIMEOUT_MS = 150_000;
const ACP_PROMPT_TIMEOUT_MS = 120_000;
const PUSH_WAIT_TIMEOUT_MS = 90_000;
const MODEL = "kimi-coding/k3.2-flash";
const ALWAYS_ON = ["external_agent_start", "external_agent_status", "external_agent_stop"];
const ALL_SEVEN = [
	"external_agent_compare",
	"external_agent_follow_up",
	"external_agent_start",
	"external_agent_status",
	"external_agent_steer",
	"external_agent_stop",
	"external_agent_wait",
];

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const worktreeRoot = path.resolve(scriptDir, "..");
const mainRepoRoot = resolveMainRepoRoot(worktreeRoot);
const devDir = path.resolve(process.env.EA_E2E_DEV_DIR || path.join(mainRepoRoot, ".dev", "live-e2e"));
const runId = `run-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
const runRoot = path.join(devDir, runId);
const dshHome = path.join(runRoot, "dsh-home");
const workDir = path.join(devDir, "work");
const diagLogPath = path.join(runRoot, "diag-tools.jsonl");
const diagModulePath = path.join(runRoot, "diag-tools.mjs");
const diagPatchPath = path.join(runRoot, "diag.patch.yml");

const seenTokens = new Set();
const activeChildren = new Set();
const results = {};
const startedAt = Date.now();

function resolveMainRepoRoot(dir) {
	try {
		const commonDir = execFileSync("git", ["rev-parse", "--git-common-dir"], {
			cwd: dir,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const absGit = path.resolve(dir, commonDir);
		if (path.basename(absGit) === ".git") return path.dirname(absGit);
	} catch {
		// Fall back to worktree root.
	}
	return dir;
}

function scrub(value) {
	let out = String(value ?? "");
	out = out.replace(/\x1b\[[0-9;]*m/g, "");
	for (const token of seenTokens) {
		if (token) out = out.split(token).join("[REDACTED]");
	}
	return out;
}

function log(msg) {
	console.log(`[e2e-live ${new Date().toISOString().slice(11, 19)}] ${scrub(msg)}`);
}

function readFreshToken() {
	const authPath = path.join(os.homedir(), ".pi", "agent", "auth.json");
	const auth = JSON.parse(fs.readFileSync(authPath, "utf8"));
	const token = auth?.["kimi-coding"]?.access;
	if (typeof token !== "string" || token.length === 0) {
		throw new Error("Missing kimi-coding.access in pi auth.json");
	}
	seenTokens.add(token);
	return token;
}

function dshEnv(extra = {}) {
	return {
		...process.env,
		DSH_HOME: dshHome,
		KIMI_CODING_API_KEY: readFreshToken(),
		EA_DIAG_LOG: diagLogPath,
		NO_COLOR: "1",
		...extra,
	};
}

function delay(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExit(proc, timeoutMs) {
	if (proc.exitCode !== null || proc.signalCode !== null) return true;
	return await new Promise((resolve) => {
		const timer = setTimeout(() => resolve(false), timeoutMs);
		proc.once("exit", () => {
			clearTimeout(timer);
			resolve(true);
		});
	});
}

function snapshotDescendantPids(rootPid) {
	const out = [];
	try {
		const ps = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
		const rows = ps
			.split("\n")
			.map((l) => l.trim().split(/\s+/).map(Number))
			.filter((r) => r.length === 2 && r.every(Number.isFinite));
		const byPpid = new Map();
		for (const [pid, ppid] of rows) {
			if (!byPpid.has(ppid)) byPpid.set(ppid, []);
			byPpid.get(ppid).push(pid);
		}
		const stack = [rootPid];
		while (stack.length) {
			const cur = stack.pop();
			for (const child of byPpid.get(cur) ?? []) {
				if (!out.includes(child)) {
					out.push(child);
					stack.push(child);
				}
			}
		}
	} catch {
		// Best-effort descendant snapshot.
	}
	return out;
}

function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function terminateProcess(proc, { endStdinFirst = true, gracefulMs = 2000 } = {}) {
	if (!proc) return;
	const descendantPids = proc.pid ? snapshotDescendantPids(proc.pid) : [];
	if (endStdinFirst) {
		try {
			proc.stdin?.end();
		} catch {
			// Ignore broken stdin.
		}
	}
	if (await waitForExit(proc, gracefulMs)) {
		await ensureDescendantsGone(descendantPids);
		return;
	}
	try {
		proc.kill("SIGTERM");
	} catch {
		// Already gone.
	}
	if (await waitForExit(proc, 3000)) {
		await ensureDescendantsGone(descendantPids);
		return;
	}
	try {
		proc.kill("SIGKILL");
	} catch {
		// Already gone.
	}
	await waitForExit(proc, 5000);
	await ensureDescendantsGone(descendantPids);
}

async function ensureDescendantsGone(pids) {
	const survivors = pids.filter((pid) => pid !== process.pid && pidAlive(pid));
	if (survivors.length === 0) return;
	await delay(500);
	for (const pid of survivors.filter((p) => pidAlive(p))) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
}

function spawnTracked(command, args, options) {
	const proc = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], ...options });
	activeChildren.add(proc);
	proc.once("exit", () => activeChildren.delete(proc));
	return proc;
}

async function runHeadless(prompt, { patchPath, timeoutMs = HEADLESS_TIMEOUT_MS } = {}) {
	const args = ["--profile", "ea-live"];
	if (patchPath) args.push("--patch", patchPath);
	args.push("headless", prompt);
	const env = dshEnv();
	const start = Date.now();
	const proc = spawnTracked("dsh", args, { cwd: workDir, env });
	let stdout = "";
	let stderr = "";
	proc.stdout.on("data", (chunk) => {
		stdout += chunk.toString("utf8");
	});
	proc.stderr.on("data", (chunk) => {
		stderr += chunk.toString("utf8");
	});
	const timer = setTimeout(() => {
		try {
			proc.kill("SIGKILL");
		} catch {
			// Ignore.
		}
	}, timeoutMs);
	const exitCode = await new Promise((resolve, reject) => {
		proc.once("error", reject);
		proc.once("exit", (code, signal) => resolve(code ?? `signal:${signal}`));
	});
	clearTimeout(timer);
	const descendants = [];
	await ensureDescendantsGone(descendants);
	return {
		code: exitCode,
		durationMs: Date.now() - start,
		stdout: scrub(stdout),
		stderr: scrub(stderr),
	};
}

function makeProfile(profileName, bundles, extraPatchItems = []) {
	const profileDir = path.join(dshHome, "profiles", profileName);
	fs.mkdirSync(path.join(profileDir, "node_modules"), { recursive: true });
	fs.writeFileSync(
		path.join(profileDir, "package.json"),
		JSON.stringify(
			{
				name: `dsh-profile-${profileName}`,
				private: true,
				dependencies: { "dsh-external-agent": `link:${worktreeRoot}` },
				dsh: { profile: { bundles } },
			},
			null,
			2,
		),
	);
	const linkPath = path.join(profileDir, "node_modules", "dsh-external-agent");
	if (!fs.existsSync(linkPath)) fs.symlinkSync(worktreeRoot, linkPath, "dir");
	fs.writeFileSync(path.join(profileDir, "cordis.yml"), "[]\n");
	fs.writeFileSync(
		path.join(profileDir, "pnpm-workspace.yaml"),
		"packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n",
	);
	const patch = [
		{ id: "session-telemetry-otel", disabled: true },
		{ id: "llm-deepseek", disabled: true },
		{ id: "llm-deepseek-account", disabled: true },
		{
			id: "llm-pi-ai",
			name: "@deepseek-ai/dsh-llm-pi-ai",
			config: { providers: { "kimi-coding": { apiKeyEnv: "KIMI_CODING_API_KEY", models: [] } } },
		},
		{
			id: "agent-default-model",
			name: "@deepseek-ai/dsh-agent-default-model",
			config: { provider: "kimi-coding", model: "k3.2-flash" },
		},
		{
			id: "permission",
			name: "@deepseek-ai/dsh-permission-presets",
			config: {
				presets: {
					"read-only": { sandbox: "read-only", approval: "never" },
					"workspace-write": { sandbox: "workspace-write", approval: "never" },
					"danger-full-access": { sandbox: "danger-full-access", approval: "never" },
				},
				defaultPreset: "workspace-write",
			},
		},
		...extraPatchItems,
	];
	fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), stringify(patch));
}

function writeDiagPlugin() {
	const code = `import { appendFileSync } from "node:fs";
export const name = "ea-live-diag-tools";
export const inject = ["tools"];
export function apply(ctx) {
  const logPath = process.env.EA_DIAG_LOG;
  const extTools = (agent) => {
    try {
      return ctx.tools.getAll(agent).map((t) => t.name).filter((n) => n.startsWith("external_agent")).sort();
    } catch (err) {
      return ["ERR:" + String((err && err.message) || err)];
    }
  };
  const write = (entry) => {
    try { appendFileSync(logPath, JSON.stringify(entry) + "\\n"); } catch {}
  };
  ctx.on("agent/created", (payload) => {
    const agent = payload && payload.agent;
    const agentId = agent ? String(agent.id) : null;
    const immediateTools = extTools(agent);
    setTimeout(() => {
      write({ event: "agent/created", agentId, tools: extTools(agent), immediateTools, at: Date.now() });
    }, 0);
  });
  ctx.on("tools/result", (exec, result) => {
    try {
      if (!exec || !String(exec.name || "").startsWith("external_agent_")) return;
      let details = null;
      try {
        const rawDetails = (result && result.meta) || (result && result.value && result.value.details) || (result && result.details) || null;
        details = JSON.parse(JSON.stringify(rawDetails));
      } catch {}
      const blocks = result && Array.isArray(result.content) ? result.content : [];
      const text = blocks.map((b) => (b && typeof b.text === "string" ? b.text : "")).join("\\n").slice(0, 20000);
      write({
        event: "tools/result",
        name: exec.name,
        agentId: exec.agent ? String(exec.agent.id) : null,
        tools: extTools(exec.agent),
        isError: Boolean(result && result.isError),
        details,
        text,
        at: Date.now(),
      });
    } catch {}
  });
}
`;
	fs.writeFileSync(diagModulePath, code);
	fs.writeFileSync(
		diagPatchPath,
		stringify([{ insert: [{ id: "ea-live-diag-tools", name: pathToFileURL(diagModulePath).href }] }]),
	);
}

function readDiagEntries() {
	if (!fs.existsSync(diagLogPath)) return [];
	return fs.readFileSync(diagLogPath, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			try {
				return JSON.parse(line);
			} catch {
				return null;
			}
		})
		.filter(Boolean);
}

function walkFiles(dir, predicate, out = []) {
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(full, predicate, out);
		else if (entry.isFile() && predicate(full)) out.push(full);
	}
	return out;
}

function readSessionLogs() {
	const files = walkFiles(path.join(dshHome, "sessions"), (f) =>
		f.endsWith("session.v4.jsonl.zstd") || f.endsWith(".jsonl"),
	);
	const logs = [];
	for (const file of files) {
		try {
			let raw;
			if (file.endsWith(".zstd")) raw = zstdDecompressSync(fs.readFileSync(file)).toString("utf8");
			else raw = fs.readFileSync(file, "utf8");
			const events = [];
			for (const line of raw.split("\n")) {
				if (!line.trim()) continue;
				try {
					events.push(JSON.parse(line));
				} catch {
					// Ignore partial trailing line.
				}
			}
			const header = events.find((e) => e.type === "session");
			logs.push({ file, id: header?.id ?? path.basename(path.dirname(file)), events });
		} catch {
			// Session file may still be flushing.
		}
	}
	return logs;
}

function contentText(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n");
}

function summarizeSession(log) {
	const calls = [];
	const resultsByCall = new Map();
	for (const e of log.events) {
		if (e.type === "tool/call" && typeof e.data?.name === "string") {
			let args = null;
			try {
				args = JSON.parse(e.data.arguments);
			} catch {
				args = e.data.arguments;
			}
			calls.push({ callId: e.data.callId, name: e.data.name, args });
		} else if (e.type === "tool/result") {
			const msg = e.data?.message;
			const id = msg?.toolCallId ?? msg?.callId;
			if (id) {
				resultsByCall.set(id, {
					text: contentText(msg?.content),
					isError: Boolean(msg?.isError),
				});
			}
		}
	}
	return {
		id: log.id,
		file: path.relative(mainRepoRoot, log.file),
		calls,
		resultsByCall,
		userMessages: log.events
			.filter((e) => e.type === "user/message")
			.map((e) => ({ kind: e.data?.source?.kind, text: contentText(e.data?.content) })),
		rawText: log.events.map((e) => JSON.stringify(e)).join("\n"),
	};
}

function relDev(p) {
	return path.relative(path.join(mainRepoRoot, ".dev"), p);
}

function assert(cond, message) {
	if (!cond) throw new Error(`Assertion failed: ${message}`);
}

function findArchives() {
	return walkFiles(dshHome, (f) => /[\\/]answers[\\/][^/\\]+\.md$/.test(f)).map((file) => {
		const content = fs.readFileSync(file, "utf8");
		return { file, rel: relDev(file), bytes: Buffer.byteLength(content), content };
	});
}

function extractTaskId(entry) {
	return (
		entry?.details?.task?.taskId ??
		entry?.details?.task?.id ??
		entry?.details?.taskId ??
		entry?.details?.tasks?.[0]?.taskId ??
		entry?.details?.tasks?.[0]?.id ??
		null
	);
}

async function scenarioA() {
	const t0 = Date.now();
	const diagStart = readDiagEntries().length;
	const token = `EA_PI_PONG_${crypto.randomBytes(3).toString("hex")}`;
	const prompt = [
		`Execute these exact steps in order. Do not substitute other tools.`,
		`1. Call external_agent_start with EXACTLY these JSON arguments:`,
		JSON.stringify({
			agent: "pi",
			mode: "readonly",
			model: MODEL,
			notify: "off",
			task: `Output the token ${token} as the very first line of your answer (just the token alone on line 1), then write at least 900 more words explaining in detail how compilers transform source code into machine code. Do not call any tools.`,
			verify: { command: "test -f package.json" },
			cwd: workDir,
		}),
		`2. Take the taskId from step 1's result and call external_agent_wait with {"taskIds":["<that taskId>"],"timeout":90}.`,
		`3. Reply with a final line starting with FINAL_ANSWER: followed by the worker's exact answer token and the verify status reported by the tool.`,
	].join("\n");

	const run = await runHeadless(prompt, { patchPath: diagPatchPath });
	assert(run.code === 0, `Scenario A headless exit code ${run.code}; stderr: ${run.stderr.slice(-1500)}`);
	assert(run.stdout.includes("FINAL_ANSWER"), `Scenario A stdout missing FINAL_ANSWER: ${run.stdout.slice(-800)}`);
	assert(run.stdout.includes(token), `Scenario A stdout missing token ${token}`);

	const sessions = readSessionLogs()
		.map(summarizeSession)
		.filter((s) => s.rawText.includes(token) || s.calls.some((c) => c.name === "external_agent_start"));
	assert(sessions.length >= 1, "Scenario A no matching session log found");
	const session = sessions.find((s) => s.rawText.includes(token)) ?? sessions[0];
	const toolCallNames = session.calls.map((c) => c.name);
	assert(toolCallNames.includes("external_agent_start"), "session JSONL missing external_agent_start tool/call");
	assert(toolCallNames.includes("external_agent_wait"), "session JSONL missing external_agent_wait tool/call");

	const diag = readDiagEntries().slice(diagStart);
	const created = diag.filter((e) => e.event === "agent/created");
	const afterStart = diag.filter((e) => e.event === "tools/result" && e.name === "external_agent_start");
	assert(created.length > 0, "diag missing agent/created entries");
	assert(afterStart.length > 0, "diag missing tools/result for external_agent_start");

	const expectedBefore = [...ALWAYS_ON].sort();
	const matchedCreated = created.find((e) => JSON.stringify(e.tools) === JSON.stringify(expectedBefore));
	assert(matchedCreated, `no agent had 3 lazy tools at creation: ${JSON.stringify(created.map((c) => c.tools))}`);
	const expectedAfter = [...ALL_SEVEN].sort();
	const matchedAfter = afterStart.find(
		(e) => JSON.stringify(e.tools) === JSON.stringify(expectedAfter) && (!e.agentId || e.agentId === matchedCreated.agentId),
	) ?? afterStart.find((e) => JSON.stringify(e.tools) === JSON.stringify(expectedAfter));
	assert(matchedAfter, `after start tools not all 7: ${JSON.stringify(afterStart.map((a) => a.tools))}`);

	const waitEntry = diag.find((e) => e.name === "external_agent_wait" && e.details?.kind === "external-agent-wait");
	assert(waitEntry, "diag missing external_agent_wait result");
	assert(waitEntry.text.includes(token), "wait result text missing child token");
	const waitTask = (waitEntry.details?.tasks ?? []).find((t) => t.state === "done") ?? waitEntry.details?.tasks?.[0];
	assert(waitTask?.state === "done", `task state not done: ${JSON.stringify(waitTask?.state)}`);
	const verifyExit = waitTask?.verifyResult?.exitCode ?? waitTask?.verify?.exitCode ?? null;
	const verifyTextOk = /verify[^\n]*exit 0/i.test(waitEntry.text) || verifyExit === 0;
	assert(verifyTextOk, `verify did not pass: exit=${verifyExit}, snippet=${waitEntry.text.slice(0, 600)}`);

	const archives = findArchives().filter((a) => a.content.includes(token));
	assert(archives.length >= 1, "no answer archive file contains Scenario A token");

	return {
		status: "PASS",
		durationMs: Date.now() - t0,
		headlessDurationMs: run.durationMs,
		token,
		lazyAtCreation: matchedCreated.tools,
		lazyAfterStart: matchedAfter.tools,
		sessionToolCalls: toolCallNames.filter((n) => n.startsWith("external_agent")),
		taskState: waitTask.state,
		verifyExit,
		archiveFiles: archives.map((a) => ({ path: a.rel, bytes: a.bytes })),
		sessionFile: session.file,
	};
}

class AcpClient {
	constructor(proc) {
		this.proc = proc;
		this.nextId = 1;
		this.pending = new Map();
		this.notifications = [];
		this.seq = 0;
		this.turn1Done = false;
		this.buffer = "";
		this.stderr = "";
		proc.stdout.on("data", (chunk) => this.onData(chunk.toString("utf8")));
		proc.stderr.on("data", (chunk) => {
			this.stderr += chunk.toString("utf8");
		});
		proc.on("exit", (code) => {
			const err = new Error(`ACP dsh exited unexpectedly (code ${code}): ${scrub(this.stderr.slice(-1500))}`);
			for (const { reject, timer } of this.pending.values()) {
				clearTimeout(timer);
				reject(err);
			}
			this.pending.clear();
		});
	}

	onData(chunk) {
		this.buffer += chunk;
		let idx;
		while ((idx = this.buffer.indexOf("\n")) !== -1) {
			const line = this.buffer.slice(0, idx);
			this.buffer = this.buffer.slice(idx + 1);
			if (!line.trim()) continue;
			let msg;
			try {
				msg = JSON.parse(line);
			} catch {
				continue;
			}
			if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
				const entry = this.pending.get(msg.id);
				if (entry) {
					this.pending.delete(msg.id);
					clearTimeout(entry.timer);
					if (entry.method === "session/prompt" && !msg.error) this.turn1Done = true;
					if (msg.error) entry.reject(new Error(`ACP ${entry.method} error: ${JSON.stringify(msg.error)}`));
					else entry.resolve(msg.result);
				}
			} else if (msg.method && msg.id !== undefined) {
				this.handleServerRequest(msg);
			} else if (msg.method) {
				this.notifications.push({
					seq: this.seq++,
					method: msg.method,
					params: msg.params,
					afterTurn1: this.turn1Done,
					receivedAt: Date.now(),
				});
			}
		}
	}

	handleServerRequest(msg) {
		let result = {};
		if (msg.method === "session/request_permission") {
			const options = msg.params?.options ?? [];
			const allow = options.find((o) => String(o.kind || o.optionId).includes("allow")) ?? options[0];
			result = allow
				? { outcome: { outcome: "selected", optionId: allow.optionId } }
				: { outcome: { outcome: "cancelled" } };
		}
		try {
			this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n`);
		} catch {
			// Server gone.
		}
	}

	request(method, params, timeoutMs = ACP_PROMPT_TIMEOUT_MS) {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`ACP ${method} timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer, method });
			this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, (err) => {
				if (err) {
					clearTimeout(timer);
					this.pending.delete(id);
					reject(err);
				}
			});
		});
	}
}

function updateText(params) {
	const u = params?.update;
	if (!u) return "";
	const parts = [];
	const push = (c) => {
		if (typeof c?.text === "string") parts.push(c.text);
	};
	if (Array.isArray(u.content)) u.content.forEach(push);
	else push(u.content);
	return parts.join("");
}

function currentDiagSlice(start) {
	return readDiagEntries().slice(start);
}

async function waitForNotificationQuiet(client, quietMs = 2000, maxMs = 20000) {
	const deadline = Date.now() + maxMs;
	let lastCount = client.notifications.length;
	let lastChange = Date.now();
	while (Date.now() < deadline) {
		await delay(400);
		if (client.notifications.length !== lastCount) {
			lastCount = client.notifications.length;
			lastChange = Date.now();
		} else if (Date.now() - lastChange >= quietMs) {
			return;
		}
	}
}

async function scenarioBAndOwnerIsolation() {
	const t0 = Date.now();
	const diagStart = readDiagEntries().length;
	const acpProfile = "ea-live-acp";
	makeProfile(
		acpProfile,
		["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app", "dsh-external-agent"],
		[
			{
				id: "acp",
				name: "@deepseek-ai/dsh-acp",
				config: { provider: "kimi-coding", model: "k3.2-flash" },
			},
		],
	);

	const args = ["--profile", acpProfile, "--patch", diagPatchPath];
	const proc = spawnTracked("dsh", args, { cwd: workDir, env: dshEnv() });
	const client = new AcpClient(proc);
	const token = `EA_PUSH_OK_${crypto.randomBytes(3).toString("hex")}`;
	const evidence = { token };
	let session1Id = null;
	let session2Id = null;
	let status2Entry = null;

	try {
		await client.request(
			"initialize",
			{
				protocolVersion: 1,
				clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
				clientInfo: { name: "ea-live-e2e", version: "1.0" },
			},
			60_000,
		);
		const s1 = await client.request("session/new", { cwd: workDir, mcpServers: [] }, 60_000);
		session1Id = s1.sessionId;
		assert(session1Id, "ACP session/new returned no sessionId");

		const promptText = [
			`Call tool external_agent_start with EXACTLY these JSON arguments:`,
			JSON.stringify({
				agent: "pi",
				mode: "readonly",
				model: MODEL,
				notify: "followUp",
				task: `Reply with exactly the token ${token} and nothing else. Do not call any tools.`,
			}),
			`Do NOT call external_agent_wait, external_agent_status or any other external_agent tool afterwards.`,
			`Immediately finish your turn replying with just WAITING_NOW.`,
		].join("\n");

		const promptStart = Date.now();
		const promptResp = await client.request(
			"session/prompt",
			{ sessionId: session1Id, prompt: [{ type: "text", text: promptText }] },
			ACP_PROMPT_TIMEOUT_MS,
		);
		const promptDurationMs = Date.now() - promptStart;
		client.turn1Done = true;
		evidence.turn1StopReason = promptResp?.stopReason ?? null;
		evidence.turn1DurationMs = promptDurationMs;
		assert(evidence.turn1StopReason === "end_turn", `unexpected turn1 stopReason: ${evidence.turn1StopReason}`);

		const deadline = Date.now() + PUSH_WAIT_TIMEOUT_MS;
		let pushTextAfterTurn1 = "";
		let pushAfterTurn1ResponseText = "";
		while (Date.now() < deadline) {
			const chunks = client.notifications.filter(
				(n) => n.method === "session/update" && n.params?.update?.sessionUpdate === "agent_message_chunk",
			);
			const turn1Idx = chunks.findLastIndex((n) => updateText(n.params).includes("WAITING_NOW"));
			const afterChunks = turn1Idx >= 0 ? chunks.slice(turn1Idx + 1) : [];
			pushTextAfterTurn1 = afterChunks.map((n) => updateText(n.params)).filter(Boolean).join("");
			pushAfterTurn1ResponseText = afterChunks
				.filter((n) => n.afterTurn1)
				.map((n) => updateText(n.params))
				.filter(Boolean)
				.join("");
			if (pushTextAfterTurn1.includes(token)) break;
			await delay(500);
		}
		evidence.pushReceivedWithoutNewPrompt = pushTextAfterTurn1.includes(token);
		evidence.pushAlsoAfterSessionPromptResponse = pushAfterTurn1ResponseText.includes(token);
		if (!evidence.pushReceivedWithoutNewPrompt) {
			const sample = client.notifications
				.filter((n) => n.method === "session/update")
				.map((n) => ({ seq: n.seq, su: n.params?.update?.sessionUpdate, text: updateText(n.params).slice(0, 80) }))
				.slice(0, 60);
			const err = new Error(`T2 not seen in push session/update text after turn 1 reply; updates=${JSON.stringify(sample)}`);
			err.evidence = evidence;
			throw err;
		}
		evidence.pushReplySnippet = pushTextAfterTurn1.slice(0, 600);

		const startEntries = currentDiagSlice(diagStart).filter(
			(e) => e.event === "tools/result" && e.name === "external_agent_start",
		);
		const session1Start = startEntries.find((e) => extractTaskId(e)) ?? startEntries[0];
		const session1TaskId = extractTaskId(session1Start);
		assert(session1TaskId, "could not extract session 1 taskId from start result");
		evidence.session1TaskId = session1TaskId;

		await waitForNotificationQuiet(client, 2500, 25000);
		const s2 = await client.request("session/new", { cwd: workDir, mcpServers: [] }, 60_000);
		session2Id = s2.sessionId;
		assert(session2Id && session2Id !== session1Id, "session 2 id missing or equal to session 1");

		const statusPrompt =
			'Call external_agent_status with empty arguments {} (no taskId, no other args). Then reply with its exact result text verbatim.';
		const s2PromptStartedAt = Date.now();
		const s2PromptResp = await client.request(
			"session/prompt",
			{ sessionId: session2Id, prompt: [{ type: "text", text: statusPrompt }] },
			ACP_PROMPT_TIMEOUT_MS,
		);
		evidence.session2StopReason = s2PromptResp?.stopReason ?? null;

		status2Entry = [...currentDiagSlice(diagStart)]
			.reverse()
			.find(
				(e) =>
					e.event === "tools/result" &&
					e.name === "external_agent_status" &&
					e.agentId !== null &&
					e.at >= s2PromptStartedAt - 50,
			);

		const ownerScopedOk = Boolean(
			status2Entry &&
				!status2Entry.text.includes(session1TaskId) &&
				!JSON.stringify(status2Entry.details ?? {}).includes(session1TaskId),
		);
		assert(ownerScopedOk, `session 2 status leaked session 1 task ${session1TaskId}: ${status2Entry?.text}`);
	} finally {
		await terminateProcess(proc, { endStdinFirst: true, gracefulMs: 3000 });
	}

	assert(status2Entry, "no external_agent_status result recorded for session 2");
	const logs = readSessionLogs().map(summarizeSession);
	const session1Log = logs.find((l) => l.rawText.includes(`EA_PUSH_OK_`) && l.rawText.includes("WAITING_NOW"));
	assert(session1Log, "session 1 JSONL not found");
	const rawSession1 = readSessionLogs().find((l) => l.id === session1Log.id);
	const turn2AssistantHasToken = rawSession1?.events.some(
		(e) => e.type === "assistant/message" && e.data?.turn >= 2 && contentText(e.data?.message?.content).includes(token),
	);
	assert(turn2AssistantHasToken, "session 1 JSONL turn>=2 assistant message does not quote token");
	const extNotice = session1Log.userMessages.find((m) => m.kind === "external-agent");
	assert(extNotice, `session 1 JSONL missing user/message with source.kind='external-agent': ${JSON.stringify(session1Log.userMessages.map((m) => m.kind))}`);
	assert(extNotice.text.includes(token) || session1Log.userMessages.some((m) => m.kind === "external-agent" && m.text.includes(token)), "external-agent notice missing T2 in session JSONL");
	assert(session1Log.userMessages.some((m) => m.kind === "user" && m.text.includes("WAITING_NOW")), "session 1 JSONL missing human-origin prompt");

	const status2Details = status2Entry.details ?? {};
	return {
		scenarioB: {
			status: "PASS",
			durationMs: Date.now() - t0,
			token,
			turn1StopReason: evidence.turn1StopReason,
			pushReceivedWithoutNewPrompt: evidence.pushReceivedWithoutNewPrompt,
			pushReplySnippet: evidence.pushReplySnippet,
			pushAlsoAfterSessionPromptResponse: evidence.pushAlsoAfterSessionPromptResponse,
			turn2AssistantQuotedToken: turn2AssistantHasToken,
			notificationSourceKind: extNotice.kind,
			archiveOrSession: session1Log.file,
		},
		ownerIsolation: {
			status: "PASS",
			session1Id,
			session1TaskId: evidence.session1TaskId,
			session2Id,
			session2StatusIsError: status2Entry.isError,
			session2StatusDetailsKind: status2Details.kind ?? null,
			session2StatusTasksCount: Array.isArray(status2Details.tasks) ? status2Details.tasks.length : null,
			session2StatusTextSnippet: status2Entry.text.slice(0, 500),
			leakedSession1TaskId: status2Entry.text.includes(evidence.session1TaskId),
		},
	};
}

async function scenarioC() {
	const t0 = Date.now();
	const diagStart = readDiagEntries().length;
	const prompt = [
		`Follow these steps strictly in order:`,
		`1. Call external_agent_start with EXACTLY these JSON arguments:`,
		JSON.stringify({
			agent: "pi",
			mode: "readonly",
			model: MODEL,
			notify: "off",
			task: "Write a long essay of at least 900 words about compilers and language runtimes. End your essay with the exact line ESSAY_BASE_END. Do not call any tools.",
		}),
		`2. Immediately after step 1 returns its taskId, call external_agent_steer with {"taskId":"<taskId from step 1>","message":"Please make sure the exact sentence STEER_MARKER_LANDED appears verbatim in your essay."}`,
		`If the external_agent_steer result indicates steered is false or the message could not be steered (for example the task already settled or steering was refused), THEN call external_agent_follow_up with {"taskId":"<same taskId>","message":"Please also include the exact sentence STEER_MARKER_LANDED in your answer."}.`,
		`3. Call external_agent_wait with {"taskIds":["<taskId>"],"timeout":120}. If step 2 used external_agent_follow_up and the task is still running or the answer does not yet include STEER_MARKER_LANDED after the first wait, call external_agent_wait once more with timeout 120 so the follow-up turn finishes.`,
		`4. Finally reply starting with FINAL_STEER_REPORT: summarizing (a) exact steer outcome, (b) whether follow_up was used, (c) final task state, and (d) whether the final answer contains STEER_MARKER_LANDED.`,
	].join("\n");

	const run = await runHeadless(prompt, { patchPath: diagPatchPath });
	assert(run.code === 0, `Scenario C headless exit code ${run.code}; stderr: ${run.stderr.slice(-1500)}`);
	assert(run.stdout.includes("FINAL_STEER_REPORT"), `Scenario C missing FINAL_STEER_REPORT: ${run.stdout.slice(-1000)}`);

	const sessions = readSessionLogs()
		.map(summarizeSession)
		.filter((s) => s.rawText.includes("STEER_MARKER_LANDED"));
	assert(sessions.length >= 1, "Scenario C session log with steer marker not found");
	const session = sessions[sessions.length - 1];
	const steerCall = session.calls.find((c) => c.name === "external_agent_steer");
	assert(steerCall, "Scenario C model never called external_agent_steer in session JSONL");

	const diag = currentDiagSlice(diagStart);
	const steerResults = diag.filter((e) => e.event === "tools/result" && e.name === "external_agent_steer");
	const steerCallResult = session.resultsByCall.get(steerCall.callId);
	const steerEntry =
		steerResults.find((e) => steerCallResult && e.text === steerCallResult.text) ?? steerResults[0];
	assert(steerEntry, "diag missing external_agent_steer tool result");

	const taskId =
		(typeof steerCall.args?.taskId === "string" && !steerCall.args.taskId.includes("<") ? steerCall.args.taskId : null) ??
		steerEntry.details?.taskId ??
		extractTaskId(steerEntry);
	const waitEntries = diag.filter(
		(e) =>
			e.event === "tools/result" &&
			e.name === "external_agent_wait" &&
			Array.isArray(e.details?.tasks) &&
			e.details.tasks.some((t) => (t.taskId ?? t.id) === taskId),
	);
	const lastWait = waitEntries[waitEntries.length - 1];
	const taskSnap = lastWait?.details?.tasks?.find((t) => (t.taskId ?? t.id) === taskId);
	assert(
		taskSnap?.state === "done",
		`Scenario C task not settled done: taskId=${taskId}, state=${taskSnap?.state}, waits=${waitEntries.length}, lastWait=${(lastWait?.text ?? "none").slice(0, 400)}`,
	);

	const archives = findArchives().filter(
		(a) => a.file.includes(session.id) && path.basename(a.file).startsWith(`${taskId}-`),
	);
	const taskArchives =
		archives.length > 0
			? archives
			: findArchives().filter((a) => a.file.includes(session.id) && a.content.includes("ESSAY_BASE_END"));
	const landedInArchive = taskArchives.some((a) => a.content.includes("STEER_MARKER_LANDED"));
	const landedInWait = lastWait.text.includes("STEER_MARKER_LANDED");

	return {
		status: "PASS",
		durationMs: Date.now() - t0,
		headlessDurationMs: run.durationMs,
		taskId,
		steerToolCalled: true,
		steered: steerEntry.details?.steered ?? null,
		steerResultText: (steerEntry.text || "").slice(0, 400),
		followUpUsed: session.calls.some((c) => c.name === "external_agent_follow_up"),
		taskState: taskSnap.state,
		markerInArchive: landedInArchive,
		markerInWaitResult: landedInWait,
		archiveFiles: taskArchives.map((a) => ({ path: a.rel, bytes: a.bytes })),
		sessionFile: session.file,
	};
}

async function cleanupAll() {
	for (const proc of [...activeChildren]) {
		await terminateProcess(proc, { endStdinFirst: true, gracefulMs: 1500 });
	}
	for (const proc of activeChildren) {
		try {
			proc.kill("SIGKILL");
		} catch {
			// Ignore.
		}
	}
}

async function verifyNoLeftoverProcesses() {
	const remaining = [];
	try {
		const ps = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
		for (const line of ps.split("\n")) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			if (trimmed.includes(runRoot) || trimmed.includes(dshHome)) {
				const pid = Number(trimmed.split(/\s+/)[0]);
				if (pid && pid !== process.pid) remaining.push(trimmed.slice(0, 180));
			}
		}
	} catch {
		// Ignore ps errors.
	}
	return remaining;
}

async function main() {
	log(`Worktree root: ${worktreeRoot}`);
	log(`Dev root: ${devDir} (run ${runId})`);
	fs.mkdirSync(runRoot, { recursive: true });
	fs.mkdirSync(workDir, { recursive: true });
	fs.writeFileSync(path.join(workDir, "package.json"), JSON.stringify({ name: "x" }));

	makeProfile("ea-live", ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-headless", "dsh-external-agent"]);
	writeDiagPlugin();

	const summaryPath = path.join(devDir, "last-summary.json");
	let failed = false;
	try {
		for (const [key, fn] of [
			["A", scenarioA],
			["B_and_OwnerIsolation", scenarioBAndOwnerIsolation],
			["C", scenarioC],
		]) {
			log(`Starting scenario ${key}...`);
			try {
				const res = await fn();
				if (res.scenarioB) {
					results.scenarioB = res.scenarioB;
					results.ownerIsolation = res.ownerIsolation;
					log(`Scenario B PASS (${res.scenarioB.durationMs}ms); owner isolation PASS`);
				} else {
					results[key] = res;
					log(`Scenario ${key} PASS (${res.durationMs}ms)`);
				}
			} catch (err) {
				failed = true;
				const msg = scrub(err?.stack ?? err);
				results[key] = { status: "FAIL", error: msg, durationMs: Date.now() - startedAt, ...(err?.evidence ? { evidence: err.evidence } : {}) };
				log(`Scenario ${key} FAIL: ${msg.split("\n")[0]}`);
			}
		}
	} finally {
		await cleanupAll();
		const leftoverBeforeWipe = await verifyNoLeftoverProcesses();
		if (process.env.EA_E2E_KEEP !== "1") {
			try {
				fs.rmSync(runRoot, { recursive: true, force: true });
				fs.rmSync(workDir, { recursive: true, force: true });
			} catch (err) {
				log(`Warning removing runRoot: ${err?.message ?? err}`);
			}
		} else {
			log(`EA_E2E_KEEP=1: kept runRoot at ${runRoot}`);
		}
		const leftoverAfterWipe = await verifyNoLeftoverProcesses();
		summaryPath && fs.mkdirSync(devDir, { recursive: true });
		const summary = {
			runId,
			when: new Date().toISOString(),
			totalDurationMs: Date.now() - startedAt,
			passed: !failed,
			leftoverProcessesAfterCleanup: leftoverAfterWipe,
			leftoverProcessesBeforeWipe: leftoverBeforeWipe,
			results,
		};
		fs.writeFileSync(summaryPath, scrub(JSON.stringify(summary, null, 2)));
		log(`Summary written to ${summaryPath}`);
		console.log(scrub(JSON.stringify(summary, null, 2)));
	}
	if (failed) process.exitCode = 1;
}

process.on("SIGINT", async () => {
	await cleanupAll();
	process.exit(130);
});
process.on("SIGTERM", async () => {
	await cleanupAll();
	process.exit(143);
});

main().catch(async (err) => {
	console.error(scrub(err?.stack ?? err));
	await cleanupAll();
	process.exit(1);
});
