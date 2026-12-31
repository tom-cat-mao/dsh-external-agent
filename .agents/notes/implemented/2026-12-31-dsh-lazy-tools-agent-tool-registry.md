# Per-owner lazy tools via AgentToolRegistry and systemPrompt guidance

## Problem

pi's lazy activation used host `getActiveTools`/`setActiveTools` plus session lifecycle events (`session_start` park, `session_shutdown` for reload) on a single-session extension tool list. dsh registers tools into a process-wide `ToolRegistry`, serves many Agents concurrently, and does not mount `guidance` from `ctx.tools.include` sources. Parking the lazy four globally at startup would strip them for sessions that already activated them, and writing host tool lists per session without registry cooperation does nothing.

## Decision

- **One `AgentToolRegistry`** (`@deepseek-ai/dsh-tools/pipeline`) registered with all seven `createDshToolDefinitions` definitions and mounted once via `ctx.tools.include(registry)` (keeps `get`/`getAll` source interface; `include` does not itself make every definition active for every agent).
- **Per-owner active set controller (`src/platform/lazy-tools.ts`)**: `activeNamesByOwner` map plus `toolListHooks.forOwner = (ownerId) => ({ getActiveTools, setActiveTools })`. Applying names updates the map and, if `ctx.agents.get(ownerId)` resolves a live Agent, calls `registry.set(agent, names)`.
- **Seeding on `agent/created` and existing agents at mount**: with `lazyTools` true (volatile, read at call time via `readLazyFlag`), initial active set is `ALWAYS_ON_TOOL_NAMES` union `external_agent_*` tool names found in `session.requestHeader().tools` (restores resumed/forked sessions whose last request header already included lazy tools). Calls `setOwnerLazyParking(ownerId, true)` on hub registry to park lazy tools in hub bookkeeping; `toolListHooks.forOwner` lets hub `recordDispatch` activate the lazy four additively per owner. When `lazyTools` is false, all seven are set active immediately (`park: false`).
- **`requestHeader` and volatile updates**: `loader/volatile-update` listener reconciles parking across known/live owners and unparks all seven when `lazyTools` becomes false. No `session_shutdown` hook is needed — disposal is Cordis fiber `ctx.effect` teardown which disposes registry inclusion, resets `toolListHooks.forOwner` to prior value and unsubscribes `agent/created` and volatile listeners.
- **Guidance separately on `ctx.systemPrompt.section`**: `registerPromptGuidance` registers `tool:external-agent` building `buildPromptGuidanceText(specs, activeNamesForOwner)` per agent context (≤1,900 lazy-parked, ≤2,300 full). Prompt text and active lists stay consistent because both read controller state.

## Alternatives considered

1. **Global `ctx.tools` active list mutation shared by all sessions.** Strongest reason: one global list, minimal state. Why rejected: session B's first dispatch would expose tools in session A, or parking would remove tools from a session actively steering a task — breaks multi-session isolation.
2. **Conditionally call `ctx.tools.register` only on activation.** Strongest reason: no separate active-set map. Why rejected: registration churns global tool source and prompt cache for other sessions; `AgentToolRegistry` exists precisely to scope tool sets per agent while keeping source membership stable.
3. **Rely on tool `guidance` strings instead of `systemPrompt.section`.** Strongest reason: fewer moving parts in host `apply`. Why rejected: verified that `ctx.tools.include` sources bypass `defineTool` guidance mounting in dsh, so guidance would vanish for all seven tools.

## Consequences

Benefit: non-dispatching sessions pay prompt context for three tool schemas instead of seven, activation is per-owner and additive, resumed sessions with lazy tools in request headers keep them, and HMR teardown restores prior hooks cleanly.

Cost: controller must seed existing agents at mount and handle agents created later, and `AgentToolRegistry` state must be kept in sync with hub `setOwnerLazyParking` so hub lazy activation and dsh active tool projection never diverge.
