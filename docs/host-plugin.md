# Host plugin contract

How `dsh-external-agent` integrates with DeepSeek Harness (`dsh >=0.4.0-rc.2 <0.5.0`; devDeps offline baseline `0.4.1-alpha.1`).

## Manifest and row

Root and staged `package.json` share:
- `main: "./lib/index.js"`, `type: "module"`, `exports` (`"."`, `"./client"` → `./lib/client.js`, `"./icon"`, `"./locale/*.json"`, `"./package.json"`).
- `dsh.bundle.patch: "./cordis.patch.yml"` inserting one row `{ id: external-agent, name: dsh-external-agent }`. Profiles list `"dsh-external-agent"` in `dsh.profile.bundles`; overlays disable it with non-insert `{ id: external-agent, disabled: true }` on row id `external-agent`.
- `dsh.client` has `platform: "web"`, `external: []`, `inject` = 6 packages under `@deepseek-ai/dsh-client-` (`ui-renderer`,`locale`,`ui-tool`,`ui-sidebar-right`,`ui-commands`,`ui-session-panel`), `icon: "./assets/icon.svg"`, `locale/en.json` and `locale/zh.json` metadata.
- `engines`: node `^24.22.3 || >=26.13.1`, dsh `>=0.4.0-rc.2 <0.5.0` (dsh preflight checks semver with `includePrerelease: true`; `>=0.4.0` would exclude `0.4.0-rc.2`).

## Exports, Config and services

Named exports only (`name`, `inject`, `Config`, `apply`, `readLazyFlag`) — **no `export default`** (Cordis `unwrapExports` replaces namespace with default). `inject` = `["tools", "systemPrompt", "skills", "commands", "agents", "workingDirectory"]`.

`Config = z.object({ lazyTools: z.boolean().default(true).description(...).volatile() })` with `z` from `@deepseek-ai/schemastery`. `.volatile()` supplies a `Volatile<boolean>` cell set via profile `cordis.patch.yml` `config` or `settings/update`. `loader/volatile-update` triggers reconcile. `readLazyFlag` accepts cells, wrappers or booleans. Optional `connection` and browser services mount via `ctx.inject([...], cb)` so ACP/headless never block. `apply` first returns for `DSH_EXTERNAL_AGENT_CHILD === "1"` or `DSH_CHILD_DISABLE_EXTERNAL_AGENT === "1"`.

## Tools, lazy registry, skill and guidance

- **Tools** — `createDshToolDefinitions` converts `HubToolSpec` schemas to dsh `ParameterSchemaSpec` (`required: true` per field, nested `additionalProperties`, unsupported `minimum`/`minLength`/`pattern` folded into descriptions), `output` `{ text, details }` schema/render/`presentationMeta`, `host: "independent"`, no `timeoutMs`. All omit `isConcurrencySafe` (exclusive barriers avoid write-check TOCTOU). They go into `AgentToolRegistry` (`@deepseek-ai/dsh-tools/pipeline`) via `ctx.tools.include(registry)`; `registry.set(agent, names)` and `toolListHooks.forOwner` set per-owner active lists ([prompt-surface.md](prompt-surface.md)).
- **Skill** — one `ctx.skills.register` (no `skill-filesystem`): parses `SKILL.md` frontmatter with `yaml`, registers `description` (≤500 slice), body `content` without frontmatter, `source: "bundled"`, `path`, `resourceBase: { kind: "directory", path: skillDir }` (dsh emits base-dir line, resolves relative paths there) and `invocation: { modelInvocable: true, userInvocable: true }`.
- **Guidance** — `ctx.systemPrompt.section` (`tool:external-agent`, `interpolate: false`, order `getSectionOrder('TOOL_SUBAGENT')` fallback 2800) returns per-agent `buildPromptGuidanceText` (≤1,900/≤2,300 chars); registered on `systemPrompt` because `tools.include` skips tool `guidance`.

## Notifications: envelope and strict nextTurn

Bridge builds `createUserMessage` (`@deepseek-ai/dsh-llm`) with `source: { kind: "external-agent", form: "notice", summary: boundContextSummary(...) }` (`MessageSourceMap` augmented in `@deepseek-ai/dsh-llm/types`). Text sits in `<system-reminder><external-agent-notification ...>...</external-agent-notification></system-reminder>` with `</` neutralized, an "automated, not human-typed" line and `external_agent_status` paging hint.

Owner lookup `ctx.agents.get(ownerId)` throwing synchronously when no live Agent keeps hub `pendingNotificationIds` retrying via `retryPendingNotifications` on `agent/created` and mount. `steer` → `Agent.steer`, `followUp` → `Agent.followup`, `nextTurn` → per-owner FIFO. `agent/pre-step` listener (`{ prepend: true }`) awaits `next()`, skips `reject`/aborted steps or those without a human `user` message (`m.source.kind === 'user'`), else appends buffered notices — never waking alone or moving the human turn. Queue clears on dispose. `ctx.jobs` is unused (avoids duplicate `tool-jobs` notices and quotas); no custom session log events are appended.

## HTTP/SSE routes and `/api` auth

Mounted via `ctx.inject(['connection'], scope => scope.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch }))`:
- `POST /api/external-agent/action` — 400 on invalid JSON, non-object, missing `sessionId`/`op`; otherwise calls fleet action (scoped to `sessionId`) and returns 200 JSON.
- `GET /api/external-agent/state?sessionId=...` — 400 without `sessionId`, else 200 `FleetSnapshotDto` for that session.
- `GET /api/external-agent/events?sessionId=...` — `text/event-stream` pushing initial `{ type: "snapshot", snapshot }`, `{ type: "update" }` pushes and 15s keepalive comments; cleans subscription on request/lifetime abort or stream cancel.

`/api/` routes pass `dsh-client-connection` `/api` owner-auth first — no extra port. Client fetches document-relative `'api/external-agent/...'`.

## Bundling, peers and teardown

Host esbuild externalizes `node:*` and `@deepseek-ai/*` (inlining `typebox`/`yaml`); staged package has **zero `dependencies`/`scripts`**, 10 host peers at `"*"` (profiles set `autoInstallPeers: false`) and a `createRequire` banner. Client `lib/client.js` wraps CJS in `window.__ModuleLoader__.load({ id: 'dsh-external-agent', factory })` requiring only the 12 `PLATFORM_MODULES`.

Disposal: one idempotent `ctx.effect` teardown (`tornDown` guard) runs `shutdownHub()` (stops tasks, kills drivers, clears timers/bridges/tasks), removes `process.on('exit')` fallback, aborts HTTP/SSE lifetime and deregisters routes, disposes lazy controller/restores `toolListHooks.forOwner`, disposes Cordis fiber/effect handles (bridges, skill, commands, guidance, listeners), clears `nextTurnQueue` and restores `finalizeHooks.exec` — leaving no duplicate timers or orphan children on HMR.
