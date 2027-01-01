# Release and install

Prebuilt JavaScript plugin distribution via GitHub Releases — no npm registry publish and no build step at install time.

## Build, stage and smoke

- `npm run build` (`scripts/build.mjs`) builds host `lib/index.js` (ESM node24, `external: ['node:*', '@deepseek-ai/*']`, `createRequire` banner, `typebox`/`yaml` inlined, check rejecting `@earendil-works/` or external `typebox`/`yaml`/`cordis`) and client `lib/client.js` (browser CJS via `build-client.mjs`, 12 `PLATFORM_MODULES` externals, `__ModuleLoader__.load` wrapper checked in `node:vm` with strict `mockRequire`).
- `npm run stage` (`scripts/stage-package.mjs`) runs `build.mjs` by default (`--no-build` skips; absent `build.mjs` requires existing `lib/`). Cleans `dist-dsh-plugin/`, copies `lib/`, `cordis.patch.yml`, `skills/`, `templates/`, `hooks/codebuddy-readonly.js`, `locale/`, `assets/icon.svg`, READMEs, `LICENSE`, and writes staged `package.json`. `assertSafeStageDir` allows only external safe dirs or top-level `dist*` inside root (never root/home/ancestors).
- Staged `package.json` keeps `name`, `version`, `type: "module"`, `main`, `exports` (`.`/`./client`/`./icon`/`./locale/*.json`/`./package.json`), `files`, `dsh`, `engines` (`dsh: ">=0.4.0-rc.2 <0.5.0"`) and 10 host `peerDependencies` `"*"`; omits `scripts`/`dependencies`/`devDependencies`/`.ts` `types`. Staged tree has zero `.ts` files or `src/`/`test/`/`docs/`.

`npm run smoke` (`scripts/smoke-release.mjs`) checks staged manifest/layout, mock-ctx `apply` (7 tools via register/`include.getAll()`, skill `resourceBase`, commands, prompt section, HTTP 400/200/SSE snapshot frame + cancel, stats `{ kind: 'success' }`, disposers, child-guard no-op), client `node:vm` mount (strict 12-module `mockRequire`, 7 cards + Fleet tab slots), and `npm pack`/`tar` contents.

Real-`dsh` check defaults on when `dsh` is on `PATH` (`--no-real-dsh` or `SKIP_DSH_SMOKE=1` skips) with temp `DSH_HOME` in `.dev/test-tmp/c5-smoke-*`: inits `ea-smoke` from `acp`, runs `dsh plugin --profile ea-smoke add --offline link:<stagedDir>`, checks `dsh --profile ea-smoke --dump-config` enabled and `disabled: true` with `--patch` (`- id: external-agent\n  disabled: true`), plus offline ACP `initialize`+`session/new` (no LLM turn, child reaped, scratch removed in `finally`). Never touches real `~/.dsh`.

## Verified install commands

Current `engines` (`dsh >=0.4.0-rc.2 <0.5.0`, node `^24.22.3 || >=26.13.1`), `exports` and 10 `"*"` `peerDependencies` apply across the range; devDeps (`@deepseek-ai/dsh-*` `0.4.1-alpha.1`, `@deepseek-ai/cordis` `4.3.1-alpha.3`) pass offline typecheck/test/build/stage and smoke (`--no-real-dsh`). Commands below belong to the historical v0.1.0 verification environment (`dsh 0.4.0-rc.2` host): all ran offline with exit 0 and appended `"dsh-external-agent"` to profile `dsh.profile.bundles`.

Preflight (`plugin-manager/src/operations.ts`): `namedSpecManifest` checks `engines.dsh` before pnpm only for `path` specs (dirs with `package.json`, incl. `link:<dir>`); local `.tgz` paths install via pnpm as `file:` tarballs with post-install compatibility check.

```bash
# Linked staged dir (pnpm saves link: dependency)
dsh plugin --profile web add /abs/path/to/dist-dsh-plugin
dsh plugin --profile web add --offline "link:/abs/path/to/dist-dsh-plugin"

# Release tarball directly (saved as file:...tgz; post-install compat check)
dsh plugin --profile web add /abs/path/to/dsh-external-agent-0.1.0.tgz

# Unpacked tarball directory (package/ has package.json — preflight before pnpm)
tar -xzf dsh-external-agent-0.1.0.tgz
dsh plugin --profile web add /abs/path/to/package
```

Bundles install per profile (`dsh plugin --profile acp add ...` adds it to `acp`). Peers `"*"` come from host; profiles set `autoInstallPeers: false` (minimal fresh profiles may print non-fatal pnpm peer warnings).

## Release workflow (`release.yml`)

Triggers: `push` tags `v*` and `workflow_dispatch` required string `tag`. `permissions: contents: write`; single `release` job with fixed concurrency `dsh-external-agent-release` (`cancel-in-progress: false`).

1. Checkout `ref: ${{ inputs.tag || github.ref }}` (`fetch-depth: 0`), `actions/setup-node@v4` (`24.22.3`, npm cache), `npm ci`.
2. Tag validation step (`id: target`, `env: INPUT_TAG: ${{ inputs.tag || github.ref_name }}`, `shell: bash`, never raw `${{ github.event... }}`/`github.ref_name` in `run`): regex `^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`, `TAG === v$(package.json version)`, tag commit exists. Outputs `tag` and `version`.
3. Gates before any release write: `npm run typecheck` → `npm test` → `npm run stage` → `npm run smoke -- --no-real-dsh`.
4. Pack assets: `npm pack ./dist-dsh-plugin --pack-destination dist-release` → `dsh-external-agent-<version>.tgz`; `sha256sum` writes `<tgz>.sha256` in `dist-release`.
5. Publish with `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`: `gh release view "$TAG"` or `gh release create "$TAG" --generate-notes --verify-tag` (`--latest` on `push` only so dispatch backfills don't move latest), append install block once behind `<!-- dsh-plugin-install -->` (tarball download + `dsh plugin` commands), then `gh release upload "$TAG" "$TARBALL" "${TARBALL}.sha256" --clobber`. Release assets are `.tgz` and `.sha256` only; branch/tag force-push and `npm publish` are absent.

Re-runs/backfills are idempotent (`gh release view` reuse + `--clobber`). CI (`ci.yml`, `contents: read`) on `main` push/PR runs `npm ci`, `typecheck`, `test`, `stage`, `smoke -- --no-real-dsh` on Node `['24.22.3', '26.x']`.

See also: [architecture.md](architecture.md) · [host-plugin.md](host-plugin.md) · [capabilities.md](capabilities.md)
