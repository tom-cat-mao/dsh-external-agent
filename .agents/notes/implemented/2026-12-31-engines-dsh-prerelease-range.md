# `engines.dsh` prerelease range and bundled-prebuilt package dependencies

## Problem

The authoritative runtime target on this machine is dsh `0.4.0-rc.2`, a semver prerelease of `0.4.0`. Standard semver ranges exclude prereleases by default: `engines.dsh: ">=0.4.0 <0.5.0"` evaluates `semver.satisfies("0.4.0-rc.2", ">=0.4.0")` to **false** and `dsh plugin add` compatibility preflight would reject the plugin on its target host. Meanwhile a staged prebuilt plugin installed into a profile via `link:` or tarball must not trigger runtime `npm` dependency downloads or lifecycle scripts, and host-provided `@deepseek-ai/*` packages must not be duplicated inside the plugin bundle (duplicate Cordis module instances break `instanceof` and service identity).

## Decision

- **`engines`**: `"dsh": ">=0.4.0-rc.2 <0.5.0"` and `"node": "^24.22.3 || >=26.13.1"`. Lower bound names the exact prerelease `0.4.0-rc.2` so semver with `includePrerelease: true` matches `0.4.0-rc.2` and all subsequent `0.4.x` prereleases/releases up to `<0.5.0`. Smoke verifies satisfaction via `semver.satisfies("0.4.0-rc.2", range, { includePrerelease: true })` (or string check fallback if `semver` is not hoisted) and real `dsh plugin add` preflight.
- **Host peers external at `"*"`**: the 10 host packages (`@deepseek-ai/cordis`, `dsh-agent`, `dsh-client-connection`, `dsh-commands`, `dsh-llm`, `dsh-skill`, `dsh-system-prompt`, `dsh-tools`, `dsh-working-directory`, `@deepseek-ai/schemastery`) sit in `peerDependencies` as `"*"` — never `dependencies`. Staged `package.json` copies those peers verbatim at `"*"` and omits `scripts`, `dependencies`, `devDependencies` and `.d.ts`/`types` entries. dsh profiles set `autoInstallPeers: false` so pnpm does not fetch peer copies from a registry.
- **esbuild bundling of non-host deps**: host `lib/index.js` externalizes only `node:*` and `@deepseek-ai/*`; `typebox`, `yaml` and all `src/**` inline into `lib/index.js`. Client `lib/client.js` externalizes the 12 `PLATFORM_MODULES` (including `react`, `react/jsx-runtime`, `@deepseek-ai/dsh-client-ui-primitives`) and inlines everything else. Staged package therefore needs zero `npm`/`pnpm` install scripts and works offline via local directory link.

## Alternatives considered

1. **`engines.dsh: ">=0.4.0"` (or `"*"`).** Strongest reason: clean simple range without prerelease syntax. Why rejected: plain `>=0.4.0` fails on `0.4.0-rc.2` under semver prerelease rules; `"*"` would claim compatibility with `0.3.x` and `0.5.x` APIs we have not checked.
2. **Bundle `@deepseek-ai/*` packages into `lib/index.js` too.** Strongest reason: `lib/index.js` could be imported with zero resolvable peers anywhere on disk. Why rejected: Cordis and dsh runtime modules are stateful host singletons — bundling a second copy of Schemastery/Cordis breaks service lookups, `~standard` schema identity and module-level registries.
3. **Ship TS source and let host transpile on install (`prepare` script).** Strongest reason: no prebuilt staging step needed. Why rejected: lifecycle scripts run during `dsh plugin add` require dev toolchains and network/cache state in profile dirs; prebuilt JS runs offline immediately with zero scripts.

## Consequences

Benefit: `dsh plugin --profile web add` preflight and post-install compatibility checks pass on `0.4.0-rc.2` offline, host module identity stays single-instance, and staged tarballs unpack to self-contained JS plus assets.

Cost: when dsh `0.5.0` ships, `engines.dsh` must be bumped deliberately after checking API compatibility; `peerDependencies` ranges `"*"` rely on `engines.dsh` (not peer semver) to gate compatibility.
