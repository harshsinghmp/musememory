# Brand & Naming: **musememory**

> Canonical source for the product name. When copy, code comments, a README, a
> slide or a release note disagree with this page, this page wins.
>
> The product and the package are the same word: **musememory**.

---

## 1. The name

| | |
| :--- | :--- |
| **Name** | **musememory** |
| **Descriptor** | "musememory — local-first memory for AI coding agents." |
| **Expansion** | **musememory (AI Memory)**, when a reader needs the category spelled out |
| **Capitalization** | Always lowercase: `musememory`. Never `Musememory`, `MuseMemory`, `MUSEMEMORY`, `musememory™`. At the start of a sentence it is still `musememory`. |
| **Spacing** | One word. No space, no hyphen, no middle dot, no period, no version suffix. |
| **Former names** | *Muse Memory* (before 3.5.0) → *aimm* (3.5.0 only) → **musememory** (final) |

`musememory` is a product name, not an acronym. Expand it once, on first use in
a long document — `musememory (AI Memory)` — then use the name on its own.

---

## 2. The one-line description

> **musememory — local-first memory for AI coding agents.**

Longer forms, when a page needs a second sentence:

- "musememory saves what your agent learns to plain files on your machine, then
  hands the right notes back next session."
- "musememory is local-first memory for AI coding agents: `.memory/` on your
  disk, an in-process SQLite + FTS5 engine, and an MCP server your agent already
  knows how to call."

---

## 3. Voice

The subject of a sentence is **musememory**, and it *saves*, *recalls*,
*refuses*, *verifies* — it does things for the person reading.

- ✅ "musememory saves what your agent learns, then hands it back next session."
- ✅ "musememory refuses a credential at the door."
- ❌ "Muse saves what your agent learns…"
- ❌ "Muse Memory is a persistent cognitive memory system…"
- ❌ "The Muse will remember this for you."

Second person for the reader ("your agent", "your machine"), third person for the
product. No "we at musememory". No exclamation marks in product copy. Terminal
output follows the same rule as the website: the banner says `musememory`, not
`MUSE MEMORY`.

**Never `Muse` or `Muse Memory` alone in new copy.** Meta ships a consumer bot
called **Muse**; a bare "Muse" is ambiguous to a reader and to a search engine.
`musememory` is the safe full name, and it is the only one new copy uses.

**No volatile numbers in brand/social/OG copy unless explicitly requested.**
Do not hard-code release versions (`v4.x.x`), tool counts, profile counts,
agent counts, or test counts into OG/Twitter/GitHub preview cards, banners,
avatars, or launch posts. Keep those figures in `claims.json`, generated docs,
or release notes where they are verified and maintained. Prefer timeless
product language such as "local-first memory for AI coding agents", "written
in Blood", "cited hot facts", "secret scanning", and "no cloud account".

---

## 4. What does **not** change

The rename was a *label* change. Everything a client, a script, a config file or
a stored memory touches kept its name, so upgrading costs nothing and every
existing install keeps working.

| Surface | Stays exactly as-is |
| :--- | :--- |
| Repository & legacy (`v3.7.1`) npm package | `musememory` — `github.com/harshsinghmp/musememory` (`npx musememory` is legacy `v3.7.1` only; `v4.x` ships as a native binary) |
| Binaries | `memory`, `musememory` |
| On-disk store & every file path | `.memory/`, `.memory/**`, `CURRENT.md`, `USER.md`, `CORE.md` |
| MCP tool names (`v4.x`) | 12 lean `memory_*` tools (`memory_context`, `memory_code_read`, `memory_knowledge_read`, `memory_state_read`, `memory_provenance_read`, `memory_verify`, `memory_sync_read`, `memory_capture`, `memory_lifecycle_write`, `memory_state_write`, `memory_ops_write`, `memory_destructive`) — do not rename them; breaking a registered tool name breaks clients |
| Environment variables | `MUSE_*` (e.g. `MUSE_MCP_ALLOW_EXTERNAL_DIR`) |
| Legacy schema keys and JSON fields | unchanged by the 3.5 label rename; Pure Blood v4 later replaced the CLI/tool surface with 12 lean tools and grouped commands (see `docs/agent-reference.md`) |
| Code identifiers (legacy TypeScript) | `MuseContextInput`, `MuseHookEvent`, `resolveMuseContext`, `MUSE_MEMORY_DIRECTIVE`, … remain in the legacy `src/` tree; Blood uses `muse.*` namespaces |
| Assistant persona | `AGENTS.md` "Operating Identity: Muse" — a persona name, not the product |
| Package's historical identifier | `MuseMemory` may appear only where it names the package itself, never in new copy |

The `MUSE_*` environment prefix and the internal Blood `muse.*` namespaces are
stable identifiers, not a second product name. Registered `v4.x` MCP tools use
the `memory_*` prefix listed above. Legacy `v3.7.1` flat `muse_*` tools remain
historical and are not part of the 12-tool Pure Blood surface.

The one deliberate addition of the 3.5.0 rename survives: the MCP
`serverInfo.title` and its one-line `description` are the human-readable product
label, while `serverInfo.name` stays the protocol identifier a client stores in
its config. Both now read `musememory`.

---

## 5. Do / Don't

| Do | Don't |
| :--- | :--- |
| `musememory` | `Musememory`, `MuseMemory`, `MUSEMEMORY`, `musememory.`, `musememory-` |
| `musememory (AI Memory)` on first use in a long doc | expanding it every time |
| "musememory saves…" | "Muse saves…", "Muse Memory saves…", "aimm saves…" |
| "musememory — local-first memory for AI coding agents." | "Muse Memory — autonomous persistent cognitive memory system" |
| `musememory connect` (legacy `v3.7.1`: `npx musememory`) | `npx aimm`, `npx muse-memory` |
| `.memory/` | `.musememory/`, `.aimm/` |
| `memory_context`, `MUSE_MCP_PROFILE`, `MUSE_TOOL_DESCRIPTIONS` | `musememory_context`, `MUSEMEMORY_MCP_PROFILE` |
| "the musememory MCP server" | "musememory-mcp-server" |

Rules of thumb:

1. If it is in a shell, a config, a schema, or a stored file, the product is
   `musememory`; the stable prefixes are `memory_*` for MCP tools, `MUSE_*` for
   environment variables, and `muse.*` for internal Blood namespaces.
2. If a human reads it as the product's name — it is `musememory`, lowercase,
   one word.
3. If it is a dated record (a released CHANGELOG section, a launch report, an
   archived plan, an audit under `docs/research/`) — leave the old name alone and
   add a rename note instead. Rewriting history makes a record untrustworthy.

---

## 6. Why: the Meta Muse collision, and why the final name is the package name

The product was called **Muse Memory**. Meta shipped **Muse**, its consumer
memory bot, and the collision was not cosmetic:

- Search results for "Muse memory" returned Meta's assistant, so the product was
  undiscoverable by its own name.
- A user reading "Muse" could not tell whether the sentence was about a
  local-first MCP server or about a hosted Meta bot — the single most damaging
  kind of brand confusion for a tool whose whole argument is "your memory stays
  on your disk".
- The ambiguity reached the agent-facing surface too: an assistant told "use
  Muse" had two plausible referents.
- Trademark risk in the assistant/memory category sits with the larger, earlier
  claimant.

3.5.0 answered with **aimm**, a coined word short for *AI Memory*. It solved the
collision, but it introduced a second problem: the product suddenly had a name
different from the thing a user actually typed. Every install, every `npx`, every
package listing and every issue title said `musememory` while the banner said
`aimm`, so documentation had to explain a mapping before it could explain the
product.

**musememory** keeps the thing that worked and drops the thing that did not: the
package name, the repo name, the binary name and the product name are one word
again. It is not in use in this category, it is unambiguous next to Meta's Muse,
and it is what the user already types. The cost is length; the benefit is that
there is nothing left to reconcile.

The rename kept the architecture. Only the wordmark, the prose and the human
label changed — see §4 for the list of things that deliberately did not.

---

## 7. Where each rename landed

**3.5.0 — Muse Memory → aimm** (retired after review; kept as history)

- `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `DESIGN.md`, `AGENTS.md`
- `.agents/context/**` (current-state docs) and `.agents/standards/**`
- `docs/**` current guides
- `blood/packages/site/**` — landing copy, meta/OG tags, FAQ, and the single-page wordmark
- `scripts/build-brand-assets.ts` — the shared wordmark and card generator
- `src/**` user-facing strings — CLI help and banners, MCP `serverInfo` display
  name and tool descriptions (names untouched), error messages that name the
  product
- `package.json` `description` only (the `name` stays `musememory`)

**Final — aimm → musememory**

- Every surface above, once more, plus `docs/brand.md` (this page)
- `src/version.ts` `PRODUCT_NAME` / `PRODUCT_TAGLINE`, which is where the CLI,
  the MCP `serverInfo` title and the one-line description all read the label from
- `scripts/build-brand-assets.ts`, the single source for the
  wordmark on every card — regenerated into the OG (1200×630), Twitter
  (1200×628), banner (1280×640 / 1500×500), README (1280×400), post (1080×1080)
  and story (1080×1920) assets
- `test/**` assertions that pinned the printed name

The M mark is unchanged. It is the memory glyph, and it was never a letterform
of the name. Only the wordmark beside it changed, from `Muse|Memory` to
`aim|m` to `muse|memory` — the head in the text colour, the tail in cyan.

Records that keep their old wording on purpose: `.agents/archive/**`,
`.agents/artifacts/**`, `.agents/plans/**`, `.agents/research/**`,
`.agents/context/ticket-plan.md`, `docs/archive/**`, `docs/research/**`, released
CHANGELOG sections (including the 3.5.0 `aimm` entry) and `.stversions/**`.

---

## 8. Visual identity

The visual system is documented in **[`docs/design-guide.md`](./design-guide.md)**
and in the agent-local tokens under `.agents/brand/tokens/`.

- **Theme:** **dark blood** is the canonical public brand theme across the
  website, Studio, GitHub/social previews, OG/Twitter cards, README banners, and
  docs. Canvas `#090909`; panels `#131211` / `#0f0e0d`; hairlines `#242424` /
  `#3a3938`; text `#f0f0f0` / `#d4d4d4`; muted `#8a8a8a`; blood red `#dc1f3a`;
  hover/link red `#ff4258`; deep red `#c4162f`. The retired warm-teal/mint/plum
  palette is no longer the public brand theme.
- **Type:** Public Sans for UI, body, and headings; Space Mono for display
  hooks, code, labels, and metadata; STIX Two Text as a limited editorial
  accent. All faces are vendored locally in `assets/fonts/` under the SIL Open
  Font License. No CDN fonts.
- **Shape & depth:** flat fills, hairline borders, no shadows/blur/glass/glow/
  gradients; radii limited to 0–3px for surfaces and full-pill actions/tags.
  Red stamp blocks carry the emotional punch word.
- **Mark:** a flat five-node M-network; no gradients. Red on dark, white on red
  blocks. `musememory` stays lowercase; the public wordmark is red `#ff4258` on
  the dark canvas.
- **Voice:** direct, dry, human, slightly self-aware developer humor. Relatable
  problem first, proof second, product third. No hype, exclamation marks, or
  fake urgency. See `.agents/brand/voice.md` and `.agents/context/brand.md`.
- **Assets:** the single generator is `scripts/build-brand-assets.ts`; it writes
  `assets/brand/**`, `assets/banner.*`, and
  `assets/social/github-repo-card.png`. The site build copies fonts, OG/Twitter
  cards, and icons next to `index.html`; `blood/packages/site/layout.blood` wires
  canonical/robots/Open Graph/Twitter/JSON-LD metadata. Upload the GitHub
  repository social preview manually in Settings → Social preview (GitHub has
  no API write for it).
