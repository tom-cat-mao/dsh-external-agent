/**
 * Verify runner for `finalizeHooks.exec` (`bash -lc <cmd>`) using node:child_process.
 * Resolves `{ stdout, stderr, code }` on non-zero exit and timeout; never rejects
 * for ordinary command failures. Kills process group + child on timeout.
 */

import { spawn, type ChildProcess } from "node:child_process";

const MAX_STREAM_CHARS = 2 * 1024 * 1024;
const activeVerify = new Map<ChildProcess, () => void>();

function killTreeHard(child: ChildProcess): void {
	if (process.platform !== "win32" && typeof child.pid === "number") {
		try {
			process.kill(-child.pid, "SIGKILL");
		} catch {
			/* group already gone */
		}
	}
	try {
		child.kill("SIGKILL");
	} catch {
		/* already exited */
	}
}

/**
 * Kill and settle every in-flight verify run immediately (plugin teardown / process exit).
 * Kills process groups, destroys held stdout/stderr pipes and resolves pending promises
 * with code 137 so a detached grandchild can never keep finalize or shutdown alive.
 */
export function killActiveVerifyProcesses(): void {
	const aborts = [...activeVerify.values()];
	activeVerify.clear();
	for (const abort of aborts) {
		try {
			abort();
		} catch {
			/* best effort */
		}
	}
}

export async function verifyExec(
	command: string,
	args: string[],
	options: { cwd: string; timeout: number },
): Promise<{ stdout: string; stderr: string; code: number }> {
	return await new Promise((resolvePromise) => {
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(command, args, {
				cwd: options.cwd,
				env: process.env,
				stdio: ["ignore", "pipe", "pipe"],
				detached: process.platform !== "win32",
			});
		} catch (err) {
			resolvePromise({ stdout: "", stderr: err instanceof Error ? err.message : String(err), code: 127 });
			return;
		}

		let stdout = "";
		let stderr = "";
		let settled = false;
		let timedOut = false;
		let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
		const timeoutMs =
			typeof options.timeout === "number" && Number.isFinite(options.timeout) && options.timeout > 0
				? Math.floor(options.timeout)
				: 120_000;

		const finish = (extraStderr: string, fallbackCode: number) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (fallbackTimer) clearTimeout(fallbackTimer);
			activeVerify.delete(child);
			const finalStderr = `${stderr}${extraStderr}`;
			resolvePromise({ stdout, stderr: finalStderr, code: fallbackCode });
		};

		activeVerify.set(child, () => {
			killTreeHard(child);
			child.stdout?.destroy();
			child.stderr?.destroy();
			finish("\nverify aborted (shutdown)", 137);
		});

		const timer = setTimeout(() => {
			timedOut = true;
			killTreeHard(child);
			// Fallback resolution in case close is delayed by a detached grandchild pipe.
			fallbackTimer = setTimeout(() => finish(`\nverify timed out after ${timeoutMs}ms (killed)`, 124), 1_000);
			fallbackTimer.unref?.();
		}, timeoutMs);

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			if (stdout.length < MAX_STREAM_CHARS) stdout += chunk.slice(0, MAX_STREAM_CHARS - stdout.length);
		});
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			if (stderr.length < MAX_STREAM_CHARS) stderr += chunk.slice(0, MAX_STREAM_CHARS - stderr.length);
		});

		child.on("error", (err) => {
			finish(`\n${err.message}`, 127);
		});
		child.on("close", (code) => {
			if (timedOut) {
				finish(`\nverify timed out after ${timeoutMs}ms (killed)`, 124);
				return;
			}
			finish("", code ?? 1);
		});
	});
}

/** Alias matching Blueprint §9 wording for C3 imports. */
export const execVerify = verifyExec;
