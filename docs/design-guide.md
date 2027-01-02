# musememory Design Guide

> Canonical visual system for the **dark blood** public brand: website, Studio, GitHub/social previews, OG/Twitter cards, README banners, and docs.
>
> Naming and voice source of truth: [`docs/brand.md`](./brand.md). Agent-local design/voice rules: `.agents/brand/design.md`, `.agents/brand/voice.md`, `.agents/brand/tokens/*`. Runtime mirrors: `blood/packages/site/landing_theme.blood` (public site) and `blood/packages/site/tokens.blood` (Studio).

---

## 1. Direction

musememory is local-first memory for AI coding agents, written in Blood. The public identity is a dark editorial poster: near-black canvas, flat charcoal panels, hairline rules, blood-red stamp blocks, and tight mono display type. It should feel sharp, dry, and human — like a developer tool with a point of view, not a generic SaaS landing page.

- **Dark first, not a dark-mode option.** `#090909` is the brand canvas.
- **Flat, never elevated.** No shadows, blur/glass, neon glow, gradient washes, 3D chrome, or stock-photo collage.
- **Editorial rhythm.** Small mono eyebrows, oversized mono hooks, a single red stamp on the punch word, flat code/terminal/chat panels.
- **Human and networked.** The five-node M mark and simple node/line motifs carry the memory/agent idea; they stay decorative and accessible.
- **Square, then pill.** Surfaces use 0–3px radii; tags and pill actions use full radius.

---

## 2. Color tokens

| Role | Token | Value |
| :--- | :--- | :--- |
| Canvas | `--bg` | `#090909` |
| Panel | `--panel` | `#131211` |
| Inset panel / code | `--panel-2` | `#0f0e0d` |
| Hairline | `--line` | `#242424` |
| Strong hairline | `--line-strong` | `#3a3938` |
| Primary text | `--text` | `#f0f0f0` |
| Body copy | `--text-soft` | `#d4d4d4` |
| Muted metadata | `--muted` | `#8a8a8a` |
| White | `--white` | `#ffffff` |
| Blood red fill | `--red` | `#dc1f3a` |
| Hover/link red | `--red-hover` | `#ff4258` |
| Deep red | `--red-deep` | `#c4162f` |
| Success | `--accent-success` | `#7ee2a8` |
| Warning | `--accent-warning` | `#f2c063` |
| Danger | `--accent-danger` | `#ff9aa3` |
| Code accents | blue / orange / string / purple | `#79c0ff` / `#ff7b72` / `#a5d6ff` / `#d2a8ff` |

Contrast checked against the rendered site: body `#d4d4d4` on `#090909` ≈ 13.4:1; muted `#8a8a8a` on canvas/panel ≈ 5.4–5.8:1; links `#ff4258` on canvas/panel ≈ 5.5–5.9:1; white on `#dc1f3a` ≈ 4.9:1. Status always pairs color with a label or icon.

Do not reintroduce the retired warm-teal / purple / mint palette into public brand assets. Older CSS token names remain aliases in `tokens.blood` for compatibility, but their values map to blood red/deep red.

---

## 3. Typography

All faces are bundled locally in `assets/fonts/` (SIL OFL). No Google Fonts or CDN requests at runtime. Static TTFs feed deterministic resvg renders; WOFF2 is served to browsers.

| Role | Family | Files | Weight |
| :--- | :--- | :--- | :--- |
| UI, body, headings | **Public Sans** | `public-sans-var.woff2`, `public-sans-*.ttf` | 400–800 |
| Display, code, labels | **Space Mono** | `space-mono-400/700.woff2`, `.ttf` | 400 / 700 |
| Editorial accent | **STIX Two Text** | `stix-two-text-400.woff2`, `.ttf` | 400 |

Hierarchy:

- **Hero/social hook:** Space Mono 700, uppercase, tight tracking, large enough to read in feed previews; one word may sit in a red stamp block.
- **Section headings:** Public Sans 700–800, sentence case, tight leading.
- **Body/leads:** Public Sans 400–600, plain language, readable line length.
- **Eyebrows/labels:** Space Mono 700, uppercase, wide tracking, muted or red.
- **Code/terminal:** Space Mono 400/700 on inset panels.
- **STIX Two Text:** limited to editorial leads/quotes; not buttons or data tables.

---

## 4. Components & states

### 4.1 Buttons

- Pill shape; 44px minimum height (36px visual small variant still needs a 44px touch target).
- Primary: `#dc1f3a` fill, white text, no shadow/gradient; hover `#c4162f`; focus 2px `#ff4258` ring offset 2px.
- Secondary: transparent fill, `#3a3938` border, light text; hover panel fill + red-hover border.
- Disabled: opacity `.6`, no hover animation, `cursor: not-allowed`.

### 4.2 Panels, cards, code & chat

- Flat `#131211` panel with 1px `#242424` border and 0–3px radius. No `box-shadow` anywhere.
- Code/terminal panel: `#0f0e0d` or `#131211`, red `$` prompt, mono body, hairline dividers, horizontal scroll or wrap inside the panel.
- Chat/dialogue panel: flat panel, mono labels (`AGENT`, `YOU`), red status blocks; used for relatable memory moments.
- Card grids collapse to one column on small screens; grid children carry `min-width: 0`.

### 4.3 Badges, chips, tables, forms

- Pills/chips: full radius, flat fill, 1px hairline, mono 700 labels. Status uses semantic color + text (`RO`, `W`, `DEST`).
- Tables: flat bordered container, `#131211` header row, hairline row dividers; horizontal scroll wrapper on narrow screens.
- Inputs: `#0f0e0d` inset fill, 1px `#3a3938` border, 3px radius, 44px minimum height, 2px red-hover focus ring; visible labels and inline error text.

### 4.4 Navigation

- Sticky dark bar on `#090909` with hairline bottom border; red uppercase wordmark and mono section links.
- Active link: red text/underline or tinted panel. Mobile nav wraps/stack with 44px targets.

### 4.5 Seven required UI states

Every interactive component handles: **default, loading** (content-shaped skeleton, never a lone spinner), **empty** (helpful copy + CTA), **error** (inline message + retry), **focus** (visible 2px ring), **disabled**, and **mobile** (<640px stacks, full-width touch-friendly actions).

---

## 5. Layout, spacing & motion

- Spacing scale: `4, 8, 12, 16, 24, 32, 48, 64` px; section rhythm 48–72px; mobile reduces spacing.
- Container: 76–90rem max width, 20–64px gutters.
- Radius: 0 for bands, 2–3px for controls/panels, full pill for tags/actions.
- Borders: 1px hairlines; strong borders only on controls.
- Breakpoints: 1024px / 768px / 640px content-driven; no horizontal overflow at 320px.
- Touch targets: ≥44×44px preferred; WCAG 2.2 AA minimum 24×24px.
- Motion: short 120–220ms opacity/transform transitions; respect `prefers-reduced-motion`; nothing essential requires animation. Scroll/hero behavior should remain readable without JavaScript.

---

## 6. Illustration & mark

- The M mark is a flat five-node network: red `#ff4258` / `#dc1f3a` on dark, no gradients. On red blocks, use white mark.
- Decorative node/line motifs are optional; keep them flat and `aria-hidden`.
- No stock photos, no 3D chrome, no neon glow.
- Social/card visuals combine typography, stamp block, mono code/chat panels, and flat hairline frames.

---

## 7. Accessibility

- WCAG 2.2 AA minimum: 4.5:1 body text, 3:1 large text and UI boundaries.
- Focus-visible mandatory on every interactive element.
- Status never color-only; use labels/icons/semantic text.
- All images/diagrams have alt text or `<title>`/`<desc>`.
- Respect reduced motion and 200% zoom reflow; no horizontal loss at 320px.
- Site gate `scripts/site-qa.ts` checks axe-core WCAG 2.2 AA, keyboard skip link, no-JS readability, 320/768/1280 reflow, 404 recovery, social metadata, and OG/Twitter file dimensions/payload.

---

## 8. Brand assets & social previews

Generator: `scripts/build-brand-assets.ts` → deterministic SVG + PNG via resvg using `assets/fonts/`.

| Asset | Dimensions | Use |
| :--- | :--- | :--- |
| `assets/brand/og.png` / `.svg` | 1200×630 | Website Open Graph preview |
| `assets/brand/twitter-card.png` / `.svg` | 1200×628 | X/Twitter `summary_large_image` |
| `assets/brand/banner.png` / `.svg` | 1280×640 | Repository banner |
| `assets/brand/readme-banner.png` / `.svg` | 1280×400 | README banner |
| `assets/brand/social/post-1080.png` | 1080×1080 | Square social post |
| `assets/brand/social/banner-1500x500.png` | 1500×500 | Social cover |
| `assets/brand/social/story-1080x1920.png` | 1080×1920 | Story |
| `assets/brand/social/avatar-400.png` | 400×400 | Profile tile (must survive circular crop) |
| `assets/brand/favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png` | 64/180/192/512 | Site icons |
| `assets/social/github-repo-card.png` / `.svg` | 1280×640 | GitHub repository social preview |

Rules:

- **Timeless copy:** no release versions (`v4.x.x`), tool/profile/agent/test counts, or other volatile figures in brand/social/OG/GitHub art unless explicitly requested. Use qualitative product language instead.
- Every OG/Twitter asset: exact dimensions, under 300KB, absolute canonical URL, image dimensions + alt text. GitHub social preview: PNG/JPG/GIF under 1MB, recommended 1280×640; upload manually in repository Settings → Social preview (GitHub has no API write endpoint).
- Website deployment copies `og.png`, `twitter-card.png`, `favicon.svg`, touch/app icons, and fonts next to `index.html` under `/musememory/`.
- Keep copy formula-led (Problem → Promise → Proof → Benefits → CTA, AIDA, or PAS) and run a humanize pass.

---

## 9. Do / Don't

| Do | Don't |
| :--- | :--- |
| Lead with `#090909` canvas and flat panels | Add shadows, glows, glass blur, gradient meshes |
| Use red stamp blocks sparingly for the punch word | Paint every heading red |
| Use Space Mono for display/code and Public Sans for prose | Set body copy in mono or all-caps |
| Keep cards timeless and human | Bake versions/tool counts into social art |
| Ask a real question or give one CTA | Use engagement bait or fake urgency |
| Keep text inside safe margins and readable at feed size | Put tiny terminal text in a square/story card |
| Publish only sourced claims | Invent numbers, features, or legacy-only claims |

---

## 10. Implementation map

| Surface | Source of truth |
| :--- | :--- |
| Public design guide | `docs/design-guide.md` |
| Naming & voice | `docs/brand.md`; `.agents/context/brand.md`; `.agents/brand/voice.md` |
| Agent tokens & design rules | `.agents/brand/design.md`, `.agents/brand/tokens/*`, `.agents/brand/a11y.md` |
| Pure Blood SSG | `blood/packages/site/landing_theme.blood`, `layout.blood`, `pages.blood`, `build.blood` |
| Studio UI | `blood/packages/server/dashboard.blood` over `blood/packages/site/tokens.blood` |
| Brand/social/OG/GitHub assets | `scripts/build-brand-assets.ts` → `assets/brand/**`, `assets/banner.*`, `assets/social/github-repo-card.png` |
| Website delivery | `scripts/build-site.sh` copies fonts, OG/Twitter cards, and icons; `.github/workflows/pages.yml` deploys the site |
| Website metadata | `blood/packages/site/layout.blood`: canonical, robots, Open Graph, Twitter card, image dimensions/alt, favicon, JSON-LD |
| Browser/asset gate | `scripts/site-qa.ts` (`bun run site:qa`) |
| Shared fonts | `assets/fonts/*.woff2` + static `*.ttf` for offline rendering |
| Prior site implementation | Retired and removed; assets live under `assets/`, generators under `scripts/` |

---

## 11. Single-page website contract

- Pure Blood SSG writes `index.html`, `404.html`, `styles.css`, `llms.txt`, `llms-full.txt`, `robots.txt`, and `sitemap.xml`; deployment adds fonts, `og.png`, `twitter-card.png`, favicons, and icons.
- Homepage: single `<h1>`, hero with stamped marks, code/session demo, guide split, CSS-only benchmark tabs, guardrails terminal, install section, next-step cards, and two-column FAQ.
- SEO/AEO head: canonical, `robots` (`noindex,follow` on 404), description, Open Graph, Twitter `summary_large_image`, image dimensions/alt, `SoftwareApplication` + `WebSite` JSON-LD, favicon/touch icons, robots.txt, sitemap.xml.
- Browser gate (`bun run site:qa`) checks all files/assets, social metadata, image dimensions/payload, keyboard focus, axe-core WCAG 2.2 AA, no-JS readability, 320/768/1280 reflow, console cleanliness, and 404 recovery.
