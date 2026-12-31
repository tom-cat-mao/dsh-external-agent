# dsh Cordis plugin shape and defineTool schema DSL bridge

## Problem

Porting pi's hub tools to dsh changes three host contracts at once: Cordis plugin module loading, Schemastery `Config` validation and `defineTool` parameter schema validation. Naive ports break in three ways: a default export gets unwrapped by Cordis `unwrapExports` into the plugin namespace, `ParameterSchemaSpec` rejects JSON Schema keywords like `minimum`/`minLength`/`pattern` and property-map-less `required` arrays at `defineTool()` time, and non-dsh runtime deps leak as unresolved externals in staged installs.

## Decision

- **Named-only host exports**: `src/index.ts` exports `name = "dsh-external-agent"`, `inject = ["tools", "systemPrompt", "skills", "commands", "agents", "workingDirectory"]`, `Config`, `apply` and helpers — never `export default`. Imports of host packages use exact `@deepseek-ai/*` package names (`@deepseek-ai/cordis` types, `z` default from `@deepseek-ai/schemastery`, `defineTool` from `@deepseek-ai/dsh-tools`, `createUserMessage` from `@deepseek-ai/dsh-llm`) — never bare `cordis` or pi packages.
- **`Config`**: `z.object({ lazyTools: z.boolean().default(true).description(...).volatile() })`. `apply` normalizes `config.lazyTools` via `readLazyFlag` so both Volatile cells and plain booleans work. Child guard (`DSH_EXTERNAL_AGENT_CHILD === "1"`) runs at the top of `apply`.
- **Schema bridge (`createDshToolDefinitions`)**: TypeBox root object converts to a property map (`{ field: spec }`), optional properties simply omit `required: true` (never `required: false` or JSON Schema `required` arrays), nested objects specify `additionalProperties`, and unsupported keywords (`minimum`, `maximum`, `exclusive*`, `minLength`, `maxLength`, `pattern`, `minItems`, `maxItems`) are stripped with human-readable constraints folded into `description`. Hub `execute` enforces ranges/defaults in code and returns `Refused:`/`A ... is required.` text rather than throwing on bad input.
- **Uniform output and execution flags**: every tool declares mandatory `output` `{ schema: { text: string, details: json }, render, presentationMeta }` so model content and Web card `block.meta` both carry results. All tools set `host: "independent"` and omit `timeoutMs` (hub owns wait/compare deadlines and timeout policy never kills them). `isConcurrencySafe` is omitted on all seven (superseded by `2027-01-01-exclusive-tool-barriers.md`: parallel `isConcurrencySafe` raced `validateDispatch` against `startTask` across `await` template/worktree loads, and `status`/`stop`/`follow_up` mutate parent-owned hub state, which dsh's `isConcurrencySafe` contract excludes).
- **Bundling**: host esbuild inlines `typebox`, `yaml` and `src/**` while externalizing `node:*` and `@deepseek-ai/*`, with a `createRequire` banner for CJS inlined modules.

## Alternatives considered

1. **Pass raw JSON Schema from TypeBox straight into `defineTool`.** Strongest reason: zero converter code. Why rejected: `defineTool` throws `JsonSchemaError` at plugin load on root `{ type: 'object', properties }` shape or unsupported keywords, preventing the whole plugin from booting.
2. **Keep `timeoutMs` on tools so host cancels hung waits.** Strongest reason: harness-enforced ceiling without hub timers. Why rejected: fights the no-wall-clock contract and kills legitimate long `external_agent_wait` calls mid-turn; hub deadlines already bound `wait`/`compare`.
3. **Declare `typebox`/`yaml` as runtime `dependencies` instead of inlining.** Strongest reason: smaller `lib/index.js` file. Why rejected: staged package installed via pnpm link/file into profiles would need npm resolution and lifecycle/install steps; inlining yields zero runtime `dependencies` and zero `scripts`.

## Consequences

Benefit: staged bundle loads cleanly in real dsh `0.4.0-rc.2`, tool definitions pass `defineTool` schema checks at registration, and Web cards get structured `presentationMeta` for free.

Cost: constraint text in parameter descriptions must stay accurate because numeric bounds live in runtime hub validation rather than schema keywords, and nested `additionalProperties` rules must be respected by the converter.
