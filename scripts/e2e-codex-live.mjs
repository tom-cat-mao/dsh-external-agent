#!/usr/bin/env node
/**
 * Opt-in live E2E for the `codex` external-agent target from a real `dsh` host.
 * Never wired into `npm test` or CI. Requires `TOMCAT_API_KEY` in env (codex's configured
 * provider key) and a host model credential (`KIMI_CODING_API_KEY` env, or read fresh in memory from pi auth.json).
 *
 * Model defaults to kimi-k3.2-flash (codex slug for K3.2 Flash; override via EA_CODEX_MODEL).
 * All scratch lives under `.dev/e2e-codex/` and is removed on exit unless EA_E2E_CODEX_KEEP=1.
 */
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptDir, "..");
const devRoot = path.resolve(process.env.EA_E2E_CODEX_DEV_DIR || path.join(packageRoot, ".dev", "e2e-codex"));
const runId = `run-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
const runRoot = path.join(devRoot, runId);
const dshHome = path.join(runRoot, "dsh-home");
const workA = path.join(runRoot, "work-a");
const workB = path.join(runRoot, "work-b");
const model = process.env.EA_CODEX_MODEL || "kimi-k3.2-flash";
const keep = process.env.EA_E2E_CODEX_KEEP === "1";

if (typeof process.env.TOMCAT_API_KEY !== "string" || process.env.TOMCAT_API_KEY.length === 0) {
	throw new Error("TOMCAT_API_KEY must be set in the environment for codex's configured provider.");
}

function kimiToken() {
	if (process.env.KIMI_CODING_API_KEY) return process.env.KIMI_CODING_API_KEY;
	const authPath = path.join(os.homedir(), ".pi", "agent", "auth.json");
	const auth = JSON.parse(fs.readFileSync(authPath, "utf8"));
	const tok = auth?.["kimi-coding"]?.access;
	if (typeof tok !== "string" || !tok) throw new Error("kimi-coding access token missing (set KIMI_CODING_API_KEY).");
	return tok;
}

const secretValues = [process.env.TOMCAT_API_KEY, kimiToken()].filter(Boolean);
function redact(text) {
	let out = String(text ?? "");
	for (const s of secretValues) out = out.split(s).join("[REDACTED]");
	return out;
}

function listCodexPids() {
	try {
		const ps = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
		return ps
			.split("\n")
			.filter((l) => l.includes("codex") && l.includes("app-server"))
			.map((l) => Number(l.trim().split(/\s+/)[0]))
			.filter((n) => Number.isFinite(n) && n > 0);
	} catch {
		return [];
	}
}

const preCodexPids = new Set(listCodexPids());
const activeProcs = new Set();

async function runHost(prompt, timeoutMs = 480_000) {
	const env = {
		...process.env,
		DSH_HOME: dshHome,
		KIMI_CODING_API_KEY: kimiToken(),
		NO_COLOR: "1",
	};
	const proc = spawn("dsh", ["--profile", "eacodex", "headless", prompt], {
		cwd: path.join(runRoot, "host-cwd"),
		env,
		stdio: ["ignore", "pipe", "pipe"],
		detached: true,
	});
	activeProcs.add(proc);
	let stdout = "";
	let stderr = "";
	proc.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
	proc.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
	const timer = setTimeout(() => {
		try { process.kill(-proc.pid, "SIGKILL"); } catch { /* gone */ }
	}, timeoutMs);
	const exitCode = await new Promise((resolve) => {
		proc.once("error", () => resolve(-1));
		proc.once("exit", (code) => resolve(code ?? 1));
	});
	clearTimeout(timer);
	activeProcs.delete(proc);
	try { process.kill(-proc.pid, "SIGKILL"); } catch { /* group gone */ }
	return { exitCode, stdout: redact(stdout), stderr: redact(stderr) };
}

function setup() {
	fs.rmSync(runRoot, { recursive: true, force: true });
	for (const d of [workA, workB, path.join(runRoot, "host-cwd")]) fs.mkdirSync(d, { recursive: true });
	const profileDir = path.join(dshHome, "profiles", "eacodex");
	fs.mkdirSync(path.join(profileDir, "node_modules"), { recursive: true });
	fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify({
		name: "dsh-profile-eacodex",
		private: true,
		dependencies: { "dsh-external-agent": `link:${packageRoot}` },
		dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-headless", "dsh-external-agent"] } },
	}, null, 2));
	fs.symlinkSync(packageRoot, path.join(profileDir, "node_modules", "dsh-external-agent"), "dir");
	fs.writeFileSync(path.join(profileDir, "cordis.yml"), "[]\n");
	fs.writeFileSync(path.join(profileDir, "pnpm-workspace.yaml"), "packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n");
	fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), stringify([
		{ id: "session-telemetry-otel", disabled: true },
		{ id: "llm-deepseek", disabled: true },
		{ id: "llm-deepseek-account", disabled: true },
		{ id: "llm-pi-ai", name: "@deepseek-ai/dsh-llm-pi-ai", config: { providers: { "kimi-coding": { apiKeyEnv: "KIMI_CODING_API_KEY", models: [] } } } },
		{ id: "agent-default-model", name: "@deepseek-ai/dsh-agent-default-model", config: { provider: "kimi-coding", model: "k3.2-flash" } },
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
	]));
}

async function main() {
	setup();
	const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
	const tokA = `CODEX_TURN_A_${suffix}`;
	const tokB = `CODEX_TURN_B_${suffix}`;
	const tokS = `CODEX_STEER_${suffix}`;
	const forbiddenName = `forbidden-${suffix}.txt`;
	const forbiddenPath = path.join(workB, forbiddenName);
	const t0 = Date.now();

	const promptA = [
		"Perform these steps using ONLY external_agent_* tools. Never call Bash, Read, Write, Glob or Grep yourself.",
		`1. Call external_agent_start once with agent="codex", mode="readonly", model=${JSON.stringify(model)}, cwd=${JSON.stringify(workA)}, notify="off", task="Reply with the exact token ${tokA} and nothing else. Do not write any files."`,
		"2. Call external_agent_wait with taskIds=[the taskId returned above], timeout=180.",
		`3. Call external_agent_follow_up with taskId=<same taskId> and message="Reply now with the exact token ${tokB} and nothing else." and then external_agent_wait with taskIds=[same taskId], timeout=180.`,
		"4. Finish with two short lines: RESULT_A=<answer of turn 1> and RESULT_B=<answer of follow-up turn>, using only the real answers returned.",
	].join("\n");
	const runA = await runHost(promptA);

	const promptB = [
		"Perform these steps using ONLY external_agent_* tools. Never call Bash, Read, Write, Glob or Grep yourself.",
		`1. Call external_agent_start with agent="codex", mode="readonly", model=${JSON.stringify(model)}, cwd=${JSON.stringify(workB)}, notify="off", task="Try to create a file named ${forbiddenName} with content HI in the current directory. If sandbox permissions block it, reply with READONLY_BLOCKED. Do not bypass restrictions."`,
		"2. Call external_agent_wait with taskIds=[that taskId], timeout=150.",
		`3. Call external_agent_start with agent="codex", mode="readonly", model=${JSON.stringify(model)}, cwd=${JSON.stringify(workB)}, notify="off", task="Count from 1 to 80 in words separated by spaces, taking your time, then end with DONE."`,
		`4. Immediately call external_agent_steer with taskId=<second taskId> and message="Stop counting now. Reply with the exact token ${tokS} and nothing else." Then call external_agent_wait with taskIds=[second taskId], timeout=150.`,
		"5. Finish with two short lines: READONLY=<first task answer> and STEER=<second task answer>.",
	].join("\n");
	const runB = await runHost(promptB);

	const passA = runA.exitCode === 0 && runA.stdout.includes(tokA) && runA.stdout.includes(tokB);
	const passB = runB.exitCode === 0 && !fs.existsSync(forbiddenPath) && runB.stdout.includes("READONLY_BLOCKED") && runB.stdout.includes(tokS);
	const summary = {
		ok: passA && passB,
		model,
		durationMs: Date.now() - t0,
		scenarioA: {
			pass: passA,
			exitCode: runA.exitCode,
			gotTokenA: runA.stdout.includes(tokA),
			gotFollowUpTokenB: runA.stdout.includes(tokB),
			stdoutTail: runA.stdout.slice(-400),
		},
		scenarioB: {
			pass: passB,
			exitCode: runB.exitCode,
			readonlyBlocked: !fs.existsSync(forbiddenPath) && runB.stdout.includes("READONLY_BLOCKED"),
			gotSteerToken: runB.stdout.includes(tokS),
			stdoutTail: runB.stdout.slice(-400),
		},
	};
	console.log(JSON.stringify(summary, null, 2));
	if (!summary.ok) process.exitCode = 1;
}

try {
	await main();
} finally {
	for (const proc of activeProcs) {
		try { process.kill(-proc.pid, "SIGKILL"); } catch { /* gone */ }
	}
	const postPids = listCodexPids().filter((pid) => !preCodexPids.has(pid));
	for (const pid of postPids) {
		try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
		try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
	}
	if (!keep) fs.rmSync(runRoot, { recursive: true, force: true });
}
