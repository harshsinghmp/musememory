# Contributing to musememory

## Branch and PR model

- Branch `feat/*` or `fix/*` from the current integration branch (`main` in this repository). Do not commit directly to `main`.
- One pull request per focused change. Keep refactors separate from behavior changes.
- Commits use `<type>(<scope>): <summary>` with Why, What, and Verification blocks. English only. Never commit secrets.

## Development setup

The product is the Pure Blood implementation in `blood/`; there is no TypeScript/JavaScript runtime or npm package in this repository. Bun is used only as dev tooling for the browser QA gate and documentation scripts.

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd blood
blood check --all-errors
blood lint
blood test
cd ..
bun install --frozen-lockfile   # dev-only QA/doc tooling
bash scripts/build-site.sh release-site
bunx playwright-core install chromium-headless-shell
bun run site:qa --dir release-site
```

The optional Tauri tray widget lives in `apps/widget/` and uses the native binary; its Rust tests and QA are:

```bash
cargo test --manifest-path apps/widget/src-tauri/Cargo.toml
bash apps/widget/scripts/qa-linux.sh
```

## Repository gates

Run the relevant gates before requesting review:

```bash
bun run docs:check
bun run changelog:check
bun run attribution:check
bun run showreel:hash
```

There are no generated legacy `claims.json`, CLI reference, agent-capability, or MCP-tool-matrix artifacts. The machine-facing contract is maintained directly in [`docs/agent-reference.md`](docs/agent-reference.md), [`docs/harness-capability-matrix.md`](docs/harness-capability-matrix.md), and [`llms.txt`](llms.txt), with behavior covered by Blood tests.

## Docs and assets

- Human and agent docs live in `docs/`.
- The Pure Blood site source is `blood/packages/site/`. The public site is built by `musememory site build` and deployed by `.github/workflows/pages.yml`.
- Shared fonts, brand images, and showreel assets live under `assets/`.
- Dev scripts live in `scripts/`: `build-site.sh`, `site-qa.ts`, `build-brand-assets.ts`, `build-readme-gif.ts`, `build-showreel.ts`, `showreel-hash.ts`, `check-doc-links.ts`, `check-changelog.ts`, `check-attribution.ts`, and `check-landed.ts`.
- Never commit `.agents/**`; it is local-only working state. Never edit `.memory/**` directly.

Before a release (`v4.x.x` or later):

1. Keep `blood/README.md` as the single source of truth for the Pure Blood implementation.
2. Verify `README.md` quick start, uninstall, team setup, and measured claims.
3. Add a `CHANGELOG.md` entry for the target version. Never rewrite released sections.
4. Run the Blood checks, site build, browser gate, and repository gates.

## Secret-shaped documentation examples

Documentation examples deliberately contain secret-shaped strings to show what Vibeguard refuses. Those strings are why `.gitleaks.toml` allowlists `docs/`, and they are also the easiest way to leak a real credential. Four rules:

1. **Prefix synthetic values with `TEST_ONLY_`.** A reviewer and a scanner read `TEST_ONLY_sk-ant-...` as an example, not a pasted secret.
2. **Compose token-shaped strings at runtime in tests.** `"sk-ant-" + "x".repeat(24)` instead of one literal that matches a detector pattern.
3. **Never copy a real credential**, even truncated and even in a comment. If a real value reached a commit, rotate it.
4. **Expect the scanner to report fixture hits.** Synthetic hits in `docs/` are visible by design. `blood/` has no such exemption; a hit there is a finding.

The allowlist in `.gitleaks.toml` is path-scoped (`^docs/`) and extends the default rules rather than replacing them. Do not widen it to make a scan green.
