import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-skill";
import { parse as parseYaml } from "yaml";

const SKILL_NAME = "external-agent";
const DEFAULT_DESCRIPTION =
	"Run and manage external coding agents (start, status, wait, compare, steer, follow up, stop).";

export function findPackageRoot(startDir?: string): string {
	let dir = startDir ?? dirname(fileURLToPath(import.meta.url));
	for (let i = 0; i < 7; i++) {
		try {
			const pkgPath = join(dir, "package.json");
			if (existsSync(pkgPath)) {
				const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: unknown };
				if (pkg.name === "dsh-external-agent") return dir;
			}
		} catch {
			// Continue walking upward.
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return dirname(fileURLToPath(import.meta.url));
}

export function defaultSkillPath(): string {
	const envOverride = process.env.EXTERNAL_AGENT_SKILL_PATH;
	if (envOverride && envOverride.trim() !== "") return envOverride;
	return join(findPackageRoot(), "skills", SKILL_NAME, "SKILL.md");
}

export function parseSkillMarkdown(raw: string): { name: string; description: string; body: string } {
	const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
	const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
	if (!match) {
		return { name: SKILL_NAME, description: DEFAULT_DESCRIPTION, body: text.trim() };
	}
	let data: Record<string, unknown> = {};
	try {
		const parsed = parseYaml(match[1]) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			data = parsed as Record<string, unknown>;
		}
	} catch {
		data = {};
	}
	const name = typeof data.name === "string" && data.name.trim() !== "" ? data.name.trim() : SKILL_NAME;
	const description =
		typeof data.description === "string" && data.description.trim() !== ""
			? data.description.trim()
			: DEFAULT_DESCRIPTION;
	return { name, description, body: match[2].trim() };
}

export interface RegisterSkillOptions {
	skillFile?: string;
	skillFilePath?: string;
	warn?: (message: string) => void;
}

/**
 * Register the bundled `external-agent` skill from SKILL.md (frontmatter parsed
 * with `yaml`, body verbatim, `resourceBase` pointing at the skill directory).
 * Missing/unreadable SKILL.md warns and skips rather than crashing plugin load.
 * Always returns a disposer.
 */
export function registerExternalSkill(
	ctx: Context,
	skillFileOrOptions?: string | RegisterSkillOptions,
): () => void {
	const opts: RegisterSkillOptions =
		typeof skillFileOrOptions === "string"
			? { skillFile: skillFileOrOptions }
			: (skillFileOrOptions ?? {});
	const skillPath = opts.skillFile ?? opts.skillFilePath ?? defaultSkillPath();
	const skillDir = dirname(skillPath);

	const warn = (msg: string): void => {
		if (opts.warn) {
			try {
				opts.warn(msg);
				return;
			} catch {
				return;
			}
		}
		try {
			ctx.logger?.warn?.(msg);
		} catch {
			// Logger absent on minimal mocks.
		}
	};

	try {
		if (!existsSync(skillPath)) {
			warn(`dsh-external-agent: SKILL.md not found at ${skillPath}; skipping skill registration`);
			return () => {};
		}
		const raw = readFileSync(skillPath, "utf8");
		const parsed = parseSkillMarkdown(raw);
		const disposer = ctx.skills.register({
			name: parsed.name,
			description: parsed.description.slice(0, 500),
			source: "bundled",
			content: parsed.body,
			path: skillPath,
			resourceBase: { kind: "directory", path: skillDir },
			invocation: { modelInvocable: true, userInvocable: true },
		});
		return typeof disposer === "function" ? disposer : () => {};
	} catch (err) {
		warn(`dsh-external-agent: failed to register skill: ${String((err as Error)?.message ?? err)}`);
		return () => {};
	}
}
