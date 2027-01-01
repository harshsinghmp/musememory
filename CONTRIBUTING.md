# Contributing to musememory

## Branch and PR model

- Branch `feat/*` or `fix/*` from the current integration branch (`main` in this repository). Do not commit directly to `main`.
- One pull request per focused change. Keep refactors separate from behavior changes.
- Commits use `<type>(<scope>): <summary>` with Why, What, and Verification blocks. English only. Never commit secrets.

## Development setup

The current product surface is the Pure Blood binary in `blood/`. The legacy TypeScript/Bun code and tests remain in the repository for parity work.

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd blood
blood check --all-errors
blood lint
blood test
cd ..
bun install --frozen-lockfile
bun test --timeout 20000
bunx tsc --noEmit
```

Local site and browser checks:

```bash
bun run site:build
bunx playwright-core install chromium-headless-shell
bun run site:qa
```

## Repository gates

Run the relevant gates before requesting review:

```bash
bun run docs:check
bun run claims:check
bun run cli:check
bun run agents:check
bun run attribution:check
bun run changelog:check
bun run showreel:hash
bun run scripts/benchmark-retrieval.ts --entries 200 --iterations 5 --check
```

Generated files must be regenerated, never hand-edited:

- `claims.json` and `docs/mcp-tool-matrix.json`: `bun run scripts/generate-claims.ts`
- `docs/cli-reference.md`: `bun run scripts/generate-cli-reference.ts`
- `docs/agent-capabilities.md`: `bun run scripts/generate-agent-matrix.ts`

`docs/cli-reference.md` and `docs/agent-capabilities.md` currently describe the legacy TypeScript/Bun surface. The `v4.1.1` Pure Blood commands are documented in `docs/agent-reference.md`.

## Docs and assets

- Human docs live in `docs/`; historical TypeScript-era material lives in `docs/archive/`.
- The Pure Blood site source is `blood/packages/site/`. The legacy Astro workspace is retired.
- Shared fonts, brand images, and showreel assets live under `assets/`.
- Generator scripts live in `scripts/`: `build-brand-assets.ts`, `build-readme-gif.ts`, `build-showreel.ts`, `site-qa.ts`.

Before a release (`v4.x.x` or later):

1. Keep `blood/README.md` as the single source of truth for the Pure Blood port.
2. Verify `README.md` quick start, uninstall, and measured claims.
3. Add a `CHANGELOG.md` entry for the target version. Never rewrite released sections.
4. Regenerate generated docs if the surface changed.
5. Run the Blood checks, full Bun test suite, typecheck, site build, and browser gate.

## Test fixtures and secret-shaped strings

Tests that exercise redaction, attestation, and credential handling need inputs that look like secrets. Those strings are why `.gitleaks.toml` allowlists `test/` and `docs/`, and they are also the easiest way to leak a real credential. Four rules:

1. **Prefix synthetic values with `TEST_ONLY_`.** A reviewer and a scanner read `TEST_ONLY_sk-ant-...` as a fixture, not a pasted secret.
2. **Compose token-shaped strings at runtime.** `"sk-ant-" + "x".repeat(24)` instead of one literal that matches a detector pattern.
3. **Never copy a real credential**, even truncated and even in a comment. If a real value reached a commit, rotate it.
4. **Expect the scanner to report fixture hits.** Synthetic hits in `test/` are visible by design. `src/` has no such exemption; a hit there is a finding.

The allowlist in `.gitleaks.toml` is path-scoped (`^test/`, `^docs/`) and extends the default rules rather than replacing them. Do not widen it to make a scan green.
