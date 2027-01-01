# musememory Design Guide

> Visual system for the musememory product, website, documentation, and social
> assets. This guide adapts the warm, editorial, color-blocked visual language of
> the User Interviews design reference to a local-first developer tool: calm,
> human, and plain-spoken on the surface; precise and technical underneath.
>
> Canonical source for naming and voice is [`docs/brand.md`](./brand.md). This
> guide governs color, typography, layout, components, motion, and asset
> production.

---

## 1. Visual theme & atmosphere

musememory is about continuity — a machine that remembers what you worked on
without sending it anywhere. The visual system should feel like a well-edited
field notebook crossed with a trustworthy research tool:

- **Warm, not cold.** A deep teal canvas, generous white space, soft mint
  washes, and occasional plum accents. No neon, no sci-fi glow.
- **Editorial rhythm.** Large, confident sans headlines; a serif voice for
  leads and pull quotes; monospace where the subject is code or protocol.
- **Color-blocked, not elevated.** Sections separate by flat bands of color and
  hairline rules. Components sit flush on the page — no drop shadows, no glass
  blur, no glow.
- **Human and networked.** Illustration motifs are simple nodes and connecting
  lines: people, agents, and memories linked together. They stay decorative and
  never carry meaning that is not also written in text.
- **Square, then pill.** Containers use a 0–3px radius; actions and tags are
  fully rounded pills. This contrast is the signature of the system.

The existing `muse-theme` preference and toggle are preserved. Light is the
primary and default theme; dark is an optional adaptation, not the brand.

---

## 2. Color palette & roles

### 2.1 Core brand colors

| Token | Hex | Role | Usage notes |
| :--- | :--- | :--- | :--- |
| `--brand-teal` | `#1C5D5F` | Primary brand / primary actions | Buttons, links, hero band, footer band, focus ring. 7.55:1 with white. |
| `--brand-teal-deep` | `#156152` | Hover / pressed / deep accent | Primary button hover, strong callout bands. 7.33:1 with white. |
| `--brand-green` | `#278968` | Growth / secondary brand accent | Large display accents, illustration, chart fills. 4.32:1 on white — NOT for small text. |
| `--brand-purple` | `#AE6EC4` | Decorative accent | Illustration nodes, underline marks, highlight blocks. 3.60:1 on white — never body text. |
| `--brand-mint` | `#65B8A2` | Decorative tint / dark-theme link | Illustrations, dark-theme text accent (7.49:1 on dark). Never small text on white. |
| `--brand-navy` | `#283338` | Body ink / dark band | Primary text on light surfaces (12.96:1 on white). |
| `--brand-neutral` | `#E4F0F1` | Soft tint band / card fill | Quiet section background, card fill, input tint. |
| `--brand-white` | `#FFFFFF` | Primary canvas | Page background, text on teal. |
| `--brand-ink` | `#000000` | Maximum contrast | Rare headings/print, never softened into gray. |

The core palette is intentionally small. Do not introduce new dark-violet,
cyan, neon, or gradient colors into web UI or social templates.

### 2.2 Semantic status colors (separate from decorative accents)

Purple, mint, and green are decorative. Status is always communicated with a
dedicated semantic token **and** text or iconography, never by color alone.

| State | Light text/fill | Light tint | On teal/navy | Notes |
| :--- | :--- | :--- | :--- | :--- |
| Success | `#1B6E52` (6.18:1 on white) | `#E4F0F1` | `#8FE0C0` (8.72:1 on panel) | Confirmed/read-only, passing gates |
| Warning | `#8A5600` (6.16:1 on white) | `#F6EEDC` | `#F2C063` (8.01:1 on panel) | Write tools, partial support |
| Danger | `#A82634` (7.02:1 on white) | `#F8E6E8` | `#FF9AA3` (6.67:1 on panel) | Destructive tool, error |
| Info / link | `#1C5D5F` (7.55:1 on white) | `#E4F0F1` | `#8AD6C0` (10.44:1 on dark bg) | Default links |

### 2.3 Light theme surface roles

| Token | Value | Use |
| :--- | :--- | :--- |
| `--surface-canvas` | `#FFFFFF` | Page background |
| `--surface-raised` | `#FFFFFF` | Cards and figures (separated by border, not shadow) |
| `--surface-panel` | `#E4F0F1` | Tinted panels, table headers, bento tiles |
| `--surface-inset` | `#F3F8F8` | Code blocks, inputs, command previews |
| `--surface-band` | `#1C5D5F` | Full-width feature/hero/footer band |
| `--border-subtle` | `#D5E5E6` | Hairline dividers |
| `--border-strong` | `#9FBFBF` | Control borders |
| `--text-primary` | `#1F2A2E` | Headings and body |
| `--text-secondary` | `#3E4F55` | Leads, descriptions (8.56:1) |
| `--text-tertiary` | `#566A70` | Meta, captions (5.69:1) |
| `--text-on-band` | `#FFFFFF` | Text on teal/navy |
| `--text-on-band-soft` | `#E4F0F1` | Secondary text on teal (6.49:1) |

### 2.4 Dark theme adaptation (optional)

Triggered only by `<html data-theme="dark">` (saved `muse-theme` preference or
OS preference on the Pure Blood SSG). It keeps the same hierarchy, not the old
violet palette.

| Token | Value | Use |
| :--- | :--- | :--- |
| `--surface-canvas` | `#0E1B1D` | Page background |
| `--surface-raised` | `#132528` | Cards |
| `--surface-panel` | `#163335` | Tinted panels |
| `--surface-inset` | `#0B1517` | Code/inputs |
| `--border-subtle` | `#244247` | Dividers |
| `--border-strong` | `#3A6064` | Controls |
| `--text-primary` | `#F1F7F6` | Body (16.24:1) |
| `--text-secondary` | `#C5DAD8` | Leads (12.06:1) |
| `--text-tertiary` | `#A5C2BF` | Meta (9.28:1) |
| `--accent-primary` | `#65B8A2` | Links/accents (7.49:1) |
| `--accent-primary-strong` | `#8AD6C0` | Hover |
| `--accent-secondary` | `#AE6EC4` | Decorative |

---

## 3. Typography

### 3.1 Families

All faces are vendored locally (no Google Fonts request at runtime) and served
from the same origin (`font-src 'self'`).

| Role | Family | Files | Weight | Fallback stack |
| :--- | :--- | :--- | :--- | :--- |
| Display & UI | **Public Sans** (variable) | `public-sans-var.woff2` | 100–900 | `"Public Sans", "Public Sans-Fallback", system-ui, sans-serif` |
| Editorial accent | **STIX Two Text** | `stix-two-text-400.woff2` | 400 | `"STIX Two Text", Georgia, "Times New Roman", serif` |
| Code & labels | **Space Mono** | `space-mono-400.woff2`, `space-mono-700.woff2` | 400 / 700 | `"Space Mono", "IBM Plex Mono", ui-monospace, monospace` |
| Legacy code fallback | IBM Plex Mono | `plex-400.woff2`, `plex-600.woff2` | 400 / 600 | kept for existing artifacts only |
| Legacy test asset | Inter | `inter-var.woff2` | 100–900 | retained; not used by the new UI |

Font provenance (all SIL Open Font License 1.1):

- Public Sans — `@fontsource-variable/public-sans@6.0.1`, `latin-wght-normal`
- STIX Two Text — `@fontsource/stix-two-text@6.0.1`, `latin-400-normal`
- Space Mono — `@fontsource/space-mono@6.0.1`, `latin-400-normal`, `latin-700-normal`

Public Sans includes a metric-matched fallback `@font-face`
(`"Public Sans-Fallback"`, `size-adjust: 105%`, ascent/descent overrides) so the
font swap does not move layout.

### 3.2 Hierarchy

| Role | Family | Weight | Size (desktop) | Line-height | Tracking |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Display / hero | Public Sans | 700 | 48–64px (clamp) | 1.12–1.16 | −0.025em |
| Section title | Public Sans | 700 | 32–40px | 1.16 | −0.02em |
| Card title | Public Sans | 600 | 20–24px | 1.25 | −0.01em |
| Lead / lede | STIX Two Text | 400 | 20–24px | 1.5 | 0 |
| Body | Public Sans | 400 | 16–18px | 1.65 | 0 |
| Eyebrow / label | Space Mono | 700 | 11–13px, uppercase | 1.4 | 0.08em |
| Code / command | Space Mono | 400/700 | 13–15px | 1.6 | 0 |
| Caption / meta | Public Sans or Space Mono | 400 | 12–14px | 1.45 | 0 |

Rules:

- One display headline per screen; don't stack two competing hero headlines.
- Use STIX Two Text for leads, pull quotes, and editorial captions — not for
  long body paragraphs, buttons, or data tables.
- Use Space Mono for code, commands, protocol names, stats labels, and
  eyebrows. Never set a paragraph in monospace.
- Sentence case for headings and buttons. Uppercase is reserved for short
  labels and eyebrows.

---

## 4. Components

### 4.1 Buttons

- Shape: **pill** (`border-radius: 999px`).
- Minimum height: **44px** (small variant: 36px visual, padded hit area ≥44px
  where it is a primary touch action).
- Primary: `--brand-teal` fill, white text, no shadow/gradient; hover
  `--brand-teal-deep`; focus 2px focus ring offset 2px.
- Secondary: white/transparent fill, 1px `--border-strong` border,
  `--text-primary`; hover neutral tint + teal border.
- Dark-band primary: white fill, teal text; secondary: transparent with white
  border and white text.
- Font: Public Sans 600, 14–16px, no letter-spacing.
- Transitions: background/border 140ms; no scale bounce.

### 4.2 Cards, panels & surfaces

- Flat fills only: white with 1px `--border-subtle`, or `--brand-neutral`
  tint. Radius **0–3px**.
- No `box-shadow` anywhere in the UI. Elevation is replaced by color blocks,
  borders, and spacing.
- Kicker labels in Space Mono uppercase; metrics in Public Sans 700 with
  tabular numerals.
- Feature bands use full-bleed teal with white text or neutral `#E4F0F1` with
  teal/navy text. One band per page is usually enough.

### 4.3 Badges, chips & pills

- Full pill; small (11–13px) Space Mono or Public Sans 600.
- Neutral: `#E4F0F1` fill, teal text; outline: 1px border.
- Status pills use semantic color + label (e.g. "RO", "W", "DEST").
- Purple and mint are accent dots/underlines only, never the sole status cue.

### 4.4 Forms

- Inputs: 3px radius, white fill, 1px `--border-strong`, 44px minimum height;
  focus ring 2px teal with 2px offset; placeholder `--text-tertiary`.
- Labels above inputs in Public Sans 600 12–13px; helper text in tertiary.
- Error text uses danger color plus text, never red border alone.

### 4.5 Navigation

- Light bar on white with a 1px bottom border; no blur/glass, no dark
  translucent surface.
- Brand wordmark left; links right; primary CTA is a teal pill.
- Full link list collapses into the menu below **1024px**; mobile sheet is a
  white panel with teal links and 44px rows.
- Active link: teal text with a 2px underline or neutral pill.

### 4.6 Tables & code

- Tables sit in a bordered container; header row uses `--surface-panel`; cell
  borders hairline. Horizontal scroll wrapper on narrow screens.
- Code blocks: `--surface-inset` fill, 3px radius, 1px border, Space Mono,
  horizontal scrolling; inline code is tinted neutral with teal text.

---

## 5. Layout, spacing & shape

- **Spacing scale (4px base):** `4, 8, 12, 16, 20, 24, 32, 72` px. Components
  use the smaller steps; section rhythm uses 48–72px vertical padding
  (scaled down on mobile).
- **Container:** max width 1184–1216px (`76rem`), gutter 20–32px.
- **Grid:** 12-column mental model; bento/card grids collapse to one column
  below 640px. Grid children carry `min-width: 0`.
- **Radius:** `0` (bands, cards), `3px` (inputs, small controls), `999px`
  (buttons, pills). No 8–28px rounded cards.
- **Borders:** 1px hairlines; strong borders only on interactive controls.
- **Depth:** no shadows, no blur glass, no glows. Separate surfaces with color
  blocks, borders, and whitespace.
- **Breakpoints:** 1024px (nav collapse / multi-column), 768px (two-column to
  single), 480–640px (single column, full-width buttons).
- **Touch targets:** ≥44×44px for all interactive controls.
- **Motion:** short (120–220ms) opacity/transform transitions; honor
  `prefers-reduced-motion`; nothing animates offscreen; content readable
  without JavaScript.

---

## 6. Illustration & human/network motifs

- Build motifs from circles/nodes and 1.5–2px connecting lines (the logo's M is
  itself a five-node network with a held core).
- Palette: teal structure, mint and plum nodes, neutral fields, white canvas.
  On teal bands, invert to white structure with mint/plum nodes.
- Keep illustration decorative (`aria-hidden="true"`), with meaning repeated in
  text. No stock photos, no 3D chrome, no neon glow.
- Diagrams (architecture, lifecycle, charts) follow the same flat palette:
  teal axes/inks, neutral panels, semantic green/amber/red for state, Space
  Mono labels, 0–3px radii. Figures sit in a bordered white/neutral frame.

---

## 7. Accessibility

- WCAG 2.2 AA minimum: 4.5:1 body text, 3:1 large text/UI boundaries.
- Decorative accents (`#65B8A2`, `#AE6EC4`, `#278968`) are not used for small
  text on white. Use teal `#1C5D5F` or semantic dark text colors instead.
- Focus-visible is mandatory on every interactive element: 2px solid teal
  outline with 2px offset (mint/white on dark bands).
- Status is never color-only. Icons or labels accompany state colors.
- All images/diagrams have alt text or `aria-labelledby` `<title>`/`<desc>`.
- Respect reduced motion and keep 200% zoom reflow free of horizontal loss.
- The browser gate lives in `scripts/site-qa.ts` (`bun run site:qa`): it runs axe-core WCAG 2.2 AA checks, keyboard skip-link focus, no-JavaScript readability, and 320/768/1280 overflow checks against the built Pure Blood site.

---

## 8. Social, banner & brand assets

- **Logo mark:** flat teal M-network; nodes use plum/mint; core held in navy or
  white. No gradients on the mark. On teal tiles: white M with mint/plum nodes.
- **Wordmark:** lowercase `musememory`, `muse` in ink/teal, `memory` in brand
  green (or mint on dark/teal).
- **Card system:** white or teal color-block layouts, generous margins, pill
  chips, thin rules, no shadows/gradients. Use STIX Two Text for editorial
  quotes and Space Mono for commands/labels.
- **Asset surfaces generated by `scripts/build-brand-assets.ts`:**
  - `assets/brand/favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`
  - `assets/brand/og.{svg,png}`, `twitter-card.{svg,png}`, `banner.{svg,png}`,
    `readme-banner.{svg,png}`
  - `assets/brand/social/{post-1080,banner-1500x500,story-1080x1920,avatar-400}.{svg,png}`
  - root `assets/banner.{svg,png}` mirror
- **Social kits:** templates must consume these same tokens/fonts; no
  third-party runtime fonts or CDN fetches. Validate copy limits, alt text,
  and claim sources after re-rendering.

---

## 9. Do / Don't

| Do | Don't |
| :--- | :--- |
| Lead with white space and hairline rules | Add shadows, glows, glass blur, or gradients |
| Use pill buttons and tags | Use 8–28px rounded cards |
| Separate sections with teal/navy/neutral color blocks | Use rounded gradient cards |
| Use Public Sans for UI/display, STIX for leads/quotes, Space Mono for code | Use monospace for paragraphs or serif for buttons |
| Use teal `#1C5D5F` for links, primary actions, focus | Use purple/mint for small text or status alone |
| Keep the mark flat and geometric | Reintroduce the old violet→cyan gradient |
| Publish only sourced claims from `claims.json` | Invent counts or performance numbers |

---

## 10. Implementation map

| Surface | Source of truth |
| :--- | :--- |
| Public design guide (committed) | `docs/design-guide.md` |
| Naming & voice (committed) | `docs/brand.md` |
| Legacy Astro site | Retired; workspace removed after its assets and generators moved to `assets/` and `scripts/` |
| Pure Blood SSG (deployed v4 site) | `blood/packages/site/landing_theme.blood`, `layout.blood`, `pages.blood`, `build.blood` (Studio keeps shared `tokens.blood` `site_stylesheet()`) |
| Brand/banner/OG raster assets | `scripts/build-brand-assets.ts` → `assets/brand/**`, `assets/banner.*` |
| Shared fonts | `assets/fonts/*.woff2` and static `*.ttf` instances for deterministic offline rendering |
| Pure Blood fonts | copied from `assets/fonts/` into `release-site/fonts/` by `scripts/build-site.sh` and `.github/workflows/pages.yml` |
| A11y/visual/browser gate | `scripts/site-qa.ts` (`bun run site:qa`) and the CI `blood` job |
| Local agent design tokens (uncommitted) | `.agents/brand/design.md`, `.agents/brand/tokens/*` |

---

## 11. Single-page website — dark blood system (`v4.1.0+`)

The deployed Pure Blood SSG (`blood/packages/site/`) is one long-scroll editorial landing modeled on the `discord.bloodpkgs.org` layout. It replaced the warm-teal Astro website, which is now retired. It keeps Public Sans for prose and Space Mono for the display/code voice, with red stamped uppercase `<mark>` highlights, dark code/session panels, CSS-only benchmark tabs, red-ruled next-step cards, and a two-column FAQ. The landing copy follows a Problem, Agitate, Solution spine with hero AIDA pacing; facts come from `SiteClaims` and `claims.json`. Studio keeps the warm-teal `site_stylesheet()` component system and adds the Hot Cache tab.

### 11.1 Palette

| Role | Token | Value |
| :--- | :--- | :--- |
| Canvas | `--bg` | `#090909` |
| Panel | `--panel` | `#131211` |
| Panel inset | `--panel-2` | `#0f0e0d` |
| Hairline / strong rule | `--line` / `--line-strong` | `#242424` / `#3a3938` |
| Primary text | `--text` | `#f0f0f0` |
| Body copy | `--text-soft` | `#d4d4d4` |
| Muted copy / metadata | `--muted` | `#8a8a8a` |
| Blood red fill (marks, buttons, bars) | `--red` | `#dc1f3a` |
| Blood red hover / link text | `--red-hover` | `#ff4258` |
| Deep red hover | `--red-deep` | `#c4162f` |
| Code accents | `--code-blue` / `--code-orange` / `--code-string` / `--code-purple` | `#79c0ff` / `#ff7b72` / `#a5d6ff` / `#d2a8ff` |

Contrast checked with axe-core (desktop + mobile): body `#d4d4d4` on `#090909` (13.4:1), muted `#8a8a8a` on `#090909`/`#131211` (5.4–5.8:1), links `#ff4258` on `#090909`/`#131211` (5.5–5.9:1), white on `#dc1f3a` (4.9:1). Green/teal tokens (`#1C5D5F`, `#156152`, `#278968`) are absent from the landing stylesheet.

### 11.2 Layout contract

- Header: red uppercase wordmark + version badge; mono anchor nav (`Guide`, `Benchmarks`, `Questions`, `GitHub`).
- Hero: Space Mono display with `#dc1f3a` stamped marks, agent instruction panel, red primary CTA, muted pre-release note.
- Demo: 5/7 split of a Blood code panel and a `# session` chat panel.
- Split sections: prose left / code or terminal panel right; `.term-panel .code` wraps long lines.
- Benchmarks: three CSS radio tabs (`Startup`, `MCP context`, `Store size`) with hatched comparison bars and `#dc1f3a` bars for musememory.
- Next-step cards: four columns with 2px `#dc1f3a` top rules.
- Questions: two-column `<h3>`/`<p>` grid.
- Files produced by `site build`: `index.html`, `404.html`, `styles.css`, `llms.txt`, `llms-full.txt` (5 files).
- Demo shows a `doc:` hot-cache citation anchor; the guide section and Studio expose `memory://hot` and the Hot Cache tab.
- Browser gate (`bun run site:qa`) checks the 5 files, fonts, base-path URLs, keyboard skip link, axe-core WCAG 2.2 AA, no-JS readability, 320/768/1280 reflow, and 404 recovery in Chromium.
