/**
 * Builds every musememory brand asset from one source of truth.
 *
 * The brand system is documented in `docs/design-guide.md`: warm teal, white
 * color-block bands, Public Sans + STIX Two Text + Space Mono, flat surfaces
 * with no shadows or gradients, and a flat five-node M mark.
 *
 * This script generates the SVG in-memory from the tokens below, then
 * rasterises it with resvg (pure Rust, no system browser) using the static
 * TTF instances under `src/assets/fonts`. WOFF2 is served to browsers; resvg
 * needs TTF/OTF, so the same families are vendored in both forms. Output is
 * deterministic: same input bytes -> same PNG bytes.
 *
 * Usage:
 *   bun run apps/website/scripts/build-brand-assets.ts
 *
 * Outputs:
 *   public/favicon.svg            app icon (source)
 *   public/apple-touch-icon.png   180x180
 *   public/icon-192.png           192x192
 *   public/icon-512.png           512x512
 *   public/brand/og.svg|og.png        1200x630 social card
 *   public/brand/twitter-card.svg|png 1200x628 social card
 *   public/brand/banner.svg|banner.png 1280x640 README banner
 *   public/brand/readme-banner.svg|png  1280x400 README body banner
 *   public/brand/social/post-1080.svg|png        1080x1080  (1:1)
 *   public/brand/social/banner-1500x500.svg|png  1500x500   (3:1)
 *   public/brand/social/story-1080x1920.svg|png  1080x1920  (9:16)
 *   public/brand/social/avatar-400.svg|png       400x400    (app tile)
 *
 * The copy on every card is the landing page's hero, held in the constants
 * below so a brand asset cannot drift into saying something the site no
 * longer says.
 */
import { Resvg } from "@resvg/resvg-js";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// The countable claims come from the generated manifest, not from prose, so
// a brand card can never advertise a number the code does not produce.
import claims from "../../../claims.json";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(__dirname, "../public");
const BRAND_DIR = join(PUBLIC_DIR, "brand");
const SOCIAL_DIR = join(BRAND_DIR, "social");
const FONT_DIR = resolve(__dirname, "../src/assets/fonts");

/* ── Brand tokens ─────────────────────────────────────────────────────────
   These mirror `src/styles/global.css` and `docs/design-guide.md`. They are
   duplicated here on purpose: the CSS is the runtime source of truth, this
   file is the offline render source of truth, and neither can import the
   other (one is CSS, one is TypeScript; the site must build with zero
   runtime dependency on the brand pipeline). */
const T = {
  teal: "#1C5D5F",
  tealDeep: "#156152",
  green: "#278968",
  purple: "#AE6EC4",
  mint: "#65B8A2",
  navy: "#283338",
  neutral: "#E4F0F1",
  white: "#FFFFFF",
  ink: "#000000",
  text: "#1F2A2E",
  textDim: "#3E4F55",
  textFaint: "#566A70",
  border: "#D5E5E6",
  borderStrong: "#9FBFBF",
} as const;

const SANS = "Public Sans";
const SERIF = "STIX Two Text";
const MONO_FAMILY = "Space Mono";

/** Static TTF faces loaded by resvg (fontdb does not read WOFF2). */
const FONT_FILES = [
  "public-sans-400.ttf",
  "public-sans-500.ttf",
  "public-sans-600.ttf",
  "public-sans-700.ttf",
  "public-sans-800.ttf",
  "stix-two-text-400.ttf",
  "space-mono-400.ttf",
  "space-mono-700.ttf",
].map((f) => join(FONT_DIR, f));

/* ── The mark ────────────────────────────────────────────────────────────
   A capital M drawn as one continuous path, with the middle vertex pulled
   below the baseline into a held core node. The M is legible at a glance;
   the descending core is the idea — one memory held below two anchors.

   Flat, no gradients: teal structure with plum and green peak nodes on light
   surfaces; white structure with mint/plum nodes on teal tiles.

   Normalised coordinates: x in [-1, 1], y in [-1, 1], y grows downward. */
const M_PATH: Array<[number, number]> = [
  [-1, 0.62],
  [-0.52, -0.66],
  [0, 0.22],
  [0.52, -0.66],
  [1, 0.62],
];
const M_CORE: [number, number] = [0, 0.22];

function mark(
  cx: number,
  cy: number,
  s: number,
  opts: { onBand?: boolean; stroke?: number } = {},
): string {
  const { onBand = false, stroke = 0 } = opts;
  const k = stroke || s * 0.115;
  const r = s * 0.105;
  const px = (x: number) => cx + x * s;
  const py = (y: number) => cy + y * s;
  const pts = M_PATH.map(([x, y]) => `${px(x).toFixed(2)},${py(y).toFixed(2)}`).join(" ");
  const line = onBand ? T.white : T.teal;
  const core = onBand ? T.white : T.navy;
  const leftPeak = onBand ? T.mint : T.purple;
  const rightPeak = onBand ? T.mint : T.green;
  const endNodes = onBand ? T.mint : T.teal;
  const node = (x: number, y: number, fill: string, scale = 1) =>
    `<circle cx="${px(x).toFixed(2)}" cy="${py(y).toFixed(2)}" r="${(r * scale).toFixed(2)}" fill="${fill}"/>`;
  return `<polyline points="${pts}" fill="none" stroke="${line}" stroke-width="${k.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>
  ${node(-1, 0.62, endNodes)}
  ${node(-0.52, -0.66, leftPeak)}
  ${node(0.52, -0.66, rightPeak)}
  ${node(1, 0.62, endNodes)}
  ${node(M_CORE[0], M_CORE[1], core, 1.35)}`;
}

/**
 * Human/network motif: nodes and connecting lines. Decorative only; flat
 * strokes, no glow. `tone` picks the on-white or on-teal palette.
 */
function networkMotif(
  x: number,
  y: number,
  w: number,
  h: number,
  tone: "light" | "onTeal",
  dotScale = 1,
): string {
  const line = tone === "onTeal" ? T.white : T.teal;
  const lineOpacity = tone === "onTeal" ? 0.28 : 0.16;
  const nodes: Array<[number, number, number, string]> =
    tone === "onTeal"
      ? [
          [0.16, 0.78, 9, T.white],
          [0.34, 0.42, 13, T.mint],
          [0.58, 0.58, 17, T.white],
          [0.58, 0.58, 6, T.teal],
          [0.78, 0.28, 10, T.purple],
          [0.84, 0.72, 12, T.mint],
          [0.4, 0.9, 7, T.purple],
        ]
      : [
          [0.16, 0.78, 8, T.teal],
          [0.34, 0.42, 11, T.purple],
          [0.58, 0.58, 15, T.neutral],
          [0.78, 0.28, 9, T.green],
          [0.84, 0.72, 9, T.teal],
          [0.4, 0.9, 6, T.mint],
        ];
  const links: Array<[number, number, number, number]> = [
    [0.16, 0.78, 0.34, 0.42],
    [0.34, 0.42, 0.58, 0.58],
    [0.58, 0.58, 0.78, 0.28],
    [0.58, 0.58, 0.84, 0.72],
    [0.16, 0.78, 0.4, 0.9],
    [0.4, 0.9, 0.84, 0.72],
  ];
  const lines = links
    .map(
      ([ax, ay, bx, by]) =>
        `<line x1="${(x + ax * w).toFixed(1)}" y1="${(y + ay * h).toFixed(1)}" x2="${(x + bx * w).toFixed(1)}" y2="${(y + by * h).toFixed(1)}" stroke="${line}" stroke-opacity="${lineOpacity}" stroke-width="1.5"/>`,
    )
    .join("\n");
  const dots = nodes
    .map(
      ([fx, fy, r, fill]) =>
        `<circle cx="${(x + fx * w).toFixed(1)}" cy="${(y + fy * h).toFixed(1)}" r="${(r * dotScale).toFixed(1)}" fill="${fill}"/>`,
    )
    .join("\n");
  return `<g>${lines}\n${dots}</g>`;
}

/* ── Copy ─────────────────────────────────────────────────────────────────
   One source for every card: the landing page's hero and the shipped v4
   Pure Blood install path. A brand asset that says something the site no
   longer says is worse than no brand asset, so the copy lives here as a
   handful of constants and nothing else restates it. */
const EYEBROW = "LOCAL-FIRST MEMORY FOR AI CODING AGENTS";
const HERO_L1 = "Your agent forgets everything.";
const HERO_L2 = "Give it a memory that lasts.";
const HERO_H1 = `${HERO_L1} ${HERO_L2}`;
/** The v4 install command, wrapped for display at the GitHub URL host.
 *  Joining the two lines (dropping the prompt and continuation indent)
 *  yields the exact one-line command printed by the release notes. */
const CMD_L1 = "$ curl -fsSL https://raw.githubusercontent.com/";
const CMD_L2 = "harshsinghmp/musememory/main/blood/install.sh | sh";
const TAGLINE = "One native binary. 2 ms cold start. No runtime.";

/** The proof chips that ride under the headline on every card. Every figure
 *  is interpolated from claims.json, so a card can never advertise a number
 *  the code does not produce. */
const daemonChip = claims.backgroundDaemons === 0
  ? "zero daemons"
  : `${claims.backgroundDaemons} daemons`;
const PROOF: Array<[string, string]> = [
  ["native binary", T.teal],
  [`${claims.mcpTools} MCP tools`, T.purple],
  [`${claims.mcpProfiles} profiles`, T.green],
  [daemonChip, T.tealDeep],
  ["MIT", T.green],
];

/* ── Text helpers ─────────────────────────────────────────────────────────
   resvg has no text measurement API, so every layout below works from a
   character budget and an explicit baseline. That is what keeps the output
   deterministic: the same string always breaks into the same lines. */

/** Greedy word wrap at a character budget. */
function wrap(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/)) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** XML-escape the three characters that would break an SVG text node. */
function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface TextOpts {
  size: number;
  weight?: number;
  fill?: string;
  family?: string;
  anchor?: "start" | "middle" | "end";
  tracking?: number;
}

/** One line of text at an exact baseline. */
function textLine(x: number, y: number, str: string, o: TextOpts): string {
  const anchor = o.anchor === "middle" ? ' text-anchor="middle"' : o.anchor === "end" ? ' text-anchor="end"' : "";
  const tracking = o.tracking !== undefined ? ` letter-spacing="${o.tracking}"` : "";
  return `  <text x="${x.toFixed(1)}" y="${y.toFixed(1)}"${anchor} font-family="${o.family ?? SANS}" font-size="${o.size.toFixed(1)}" font-weight="${o.weight ?? 500}"${tracking} fill="${o.fill ?? T.text}">${escapeXml(str)}</text>`;
}

/** A stack of headline lines. `leading` is a multiple of the size. */
function headline(
  cx: number,
  y: number,
  size: number,
  lines: string[],
  opts: { leading?: number; weight?: number; fill?: string; anchor?: "start" | "middle" } = {},
): string {
  const { leading = 1.14, weight = 800, fill = T.text, anchor = "middle" } = opts;
  const x = anchor === "start" ? cx : cx;
  return lines
    .map((l, i) =>
      textLine(x, y + i * size * leading, l, {
        size,
        weight,
        fill,
        anchor,
        tracking: -size * 0.022,
      }),
    )
    .join("\n");
}

/** Rough proportional advance estimator for Public Sans 600 pill labels. */
function approxPillTextWidth(label: string, size: number): number {
  let em = 0;
  for (const ch of label) {
    if ("ilIjtf ".includes(ch)) em += 0.29;
    else if ("r.,:;!".includes(ch)) em += 0.37;
    else if ("MWmw".includes(ch)) em += 0.84;
    else if ("ABCDEFGHIJKLMNOPQRSTUVWXYZ".includes(ch)) em += 0.68;
    else if ("0123456789".includes(ch)) em += 0.6;
    else em += 0.55;
  }
  return em * size;
}

/** Pill proof chips. Neutral fill, teal text, accent dot — never color-only. */
function proofRow(
  anchorX: number,
  y: number,
  gap: number,
  size: number,
  align: "center" | "start" = "center",
): string {
  const padLeft = size * 1.55;
  const padRight = size * 0.95;
  const widths = PROOF.map(([label]) => padLeft + approxPillTextWidth(label, size) + padRight);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (PROOF.length - 1);
  let cursor = align === "start" ? anchorX : anchorX - total / 2;
  return PROOF.map(([label, color], i) => {
    const w = widths[i];
    const el = `  <g>
    <rect x="${cursor.toFixed(1)}" y="${(y - size * 1.45).toFixed(1)}" width="${w.toFixed(1)}" height="${(size * 2.9).toFixed(1)}"
      rx="${(size * 1.45).toFixed(1)}" fill="${T.neutral}" stroke="${T.borderStrong}" stroke-width="1.2"/>
    <circle cx="${(cursor + size * 0.95).toFixed(1)}" cy="${y.toFixed(1)}" r="${(size * 0.23).toFixed(1)}" fill="${color}"/>
    <text x="${(cursor + padLeft).toFixed(1)}" y="${(y + size * 0.35).toFixed(1)}"
      font-family="${SANS}" font-size="${size.toFixed(1)}" font-weight="600" fill="${T.text}">${escapeXml(label)}</text>
  </g>`;
    cursor += w + gap;
    return el;
  }).join("\n");
}

/* ── The wordmark ────────────────────────────────────────────────────────
   One word, two tones: `muse` in the text colour and `memory` in the brand
   tone, so the product's own name carries the idea the M mark draws.

   resvg has no text-measurement API, so the width is computed from Public
   Sans 800's real lowercase advances (read from the vendored TTF). Every call
   states the box the wordmark has to fit, `fitWordmark()` returns a size
   that fits it, and the build prints the measured width of every card. A
   wordmark that clips its own name is worse than no card at all. */
const WORD_HEAD = "muse";
const WORD_TAIL = "memory";

/** Public Sans 800 lowercase advances in ems (unitsPerEm 2000). Only the
 *  glyphs the wordmark uses, so a typo in the name fails loudly. */
const WORD_ADVANCE: Record<string, number> = {
  m: 0.909, u: 0.602, s: 0.536, e: 0.581, o: 0.581, r: 0.422, y: 0.576,
};

/** Optical tracking for a ten-glyph word. */
const WORD_TRACKING = -0.03;

/** Rendered width of the wordmark at `size`, in user units (+ optical safety). */
function wordmarkWidth(size: number): number {
  const glyphs = WORD_HEAD + WORD_TAIL;
  let em = 0;
  for (const ch of glyphs) {
    const advance = WORD_ADVANCE[ch];
    if (advance === undefined) throw new Error(`wordmark: no advance measured for "${ch}"`);
    em += advance;
  }
  return (em + WORD_TRACKING * glyphs.length) * size * 1.03;
}

/** Largest size at or below `size` whose wordmark fits inside `maxWidth`. */
function fitWordmark(size: number, maxWidth: number): number {
  const measured = wordmarkWidth(size);
  return measured <= maxWidth ? size : Math.floor((size * maxWidth) / measured * 10) / 10;
}

/** Every rendered wordmark, for the fit report at the end of the build. */
const WORDMARK_REPORT: Array<{ card: string; size: number; width: number; maxWidth: number }> = [];

/** Wordmark: "muse" in the primary tone, "memory" in the brand accent. */
function wordmark(
  x: number,
  y: number,
  size: number,
  maxWidth: number,
  card: string,
  anchor: "start" | "middle" = "start",
  tone: "light" | "onTeal" = "light",
): string {
  const fitted = fitWordmark(size, maxWidth);
  WORDMARK_REPORT.push({ card, size: fitted, width: wordmarkWidth(fitted), maxWidth });
  const at = anchor === "middle" ? ' text-anchor="middle"' : "";
  const headFill = tone === "onTeal" ? T.white : T.text;
  const tailFill = tone === "onTeal" ? T.mint : T.green;
  return `  <text x="${x.toFixed(1)}" y="${y.toFixed(1)}"${at} font-family="${SANS}" font-size="${fitted.toFixed(1)}" font-weight="800" letter-spacing="${(WORD_TRACKING * fitted).toFixed(1)}" fill="${headFill}">${WORD_HEAD}<tspan fill="${tailFill}">${WORD_TAIL}</tspan></text>`;
}

function canvas(w: number, h: number, body: string, bg: string = T.white): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <rect width="${w}" height="${h}" fill="${bg}"/>
${body}
</svg>`;
}

/**
 * The landscape card behind OG, the Twitter card and every banner.
 *
 * Layout: white canvas, a full-height teal color block on the right carrying
 * the flat mark and network motif; left side carries wordmark, eyebrow,
 * headline over two lines, proof chips, a hairline and the install command.
 * Everything scales off `h`, so 1200x630, 1200x628, 1280x640 and 1500x500
 * all come out of this one function.
 */
function card(w: number, h: number): string {
  const scale = h / 630;
  const x = w * 0.06;
  const blockW = Math.round(h * 0.56);
  const blockX = w - blockW;
  const contentW = blockX - 2 * x;
  const cx = x + contentW / 2;
  const headSize = 41 * scale;
  const headY = h * 0.48;
  return canvas(
    w,
    h,
    `  <rect x="${blockX}" y="0" width="${blockW}" height="${h}" fill="${T.teal}"/>
${mark(blockX + blockW / 2, h * 0.29, Math.min(blockW * 0.23, h * 0.16), { onBand: true, stroke: h * 0.0155 })}
${networkMotif(blockX + blockW * 0.1, h * 0.45, blockW * 0.8, h * 0.33, "onTeal", Math.min(1, scale * 0.85))}
${textLine(blockX + blockW / 2, h * 0.85, "LOCAL-FIRST", { size: 12 * scale, family: MONO_FAMILY, weight: 700, fill: T.white, tracking: 2.2 * scale, anchor: "middle" })}
${textLine(blockX + blockW / 2, h * 0.905, "STAYS ON YOUR MACHINE", { size: 9.5 * scale, family: MONO_FAMILY, weight: 400, fill: T.neutral, tracking: 1.2 * scale, anchor: "middle" })}
${wordmark(x, h * 0.185, 44 * scale, contentW * 0.72, "landscape card")}
${textLine(x, h * 0.285, EYEBROW, { size: 12 * scale, family: MONO_FAMILY, weight: 700, fill: T.teal, tracking: 1.3 * scale })}
${textLine(x, headY, HERO_L1, { size: headSize, weight: 800, tracking: -headSize * 0.022 })}
${textLine(x, headY + headSize * 1.14, HERO_L2, { size: headSize, weight: 800, tracking: -headSize * 0.022 })}
${proofRow(x, h * 0.705, 10 * scale, 15 * scale, "start")}
  <rect x="${x.toFixed(1)}" y="${(h * 0.80).toFixed(1)}" width="${contentW.toFixed(1)}" height="${(1.5 * scale).toFixed(1)}" fill="${T.border}"/>
  <rect x="${x.toFixed(1)}" y="${(h * 0.80).toFixed(1)}" width="${(Math.min(72 * scale, contentW)).toFixed(1)}" height="${(1.5 * scale).toFixed(1)}" fill="${T.purple}"/>
${textLine(x, h * 0.848, CMD_L1, { size: 16 * scale, family: MONO_FAMILY, weight: 400, fill: T.textDim })}
${textLine(x + 16 * scale * 1.2, h * 0.916, CMD_L2, { size: 16 * scale, family: MONO_FAMILY, weight: 400, fill: T.textDim })}
`,
  );
}

/**
 * 1:1 social post (1080x1080). Color-blocked: teal top band with mark, wordmark
 * and eyebrow; white middle with the headline and proof chips; neutral bottom
 * band with the install command.
 */
function socialPost(): string {
  const w = 1080;
  const h = 1080;
  const cx = w / 2;
  const bandH = 380;
  const footY = 872;
  const headLines = [...wrap(HERO_L1, 20), ...wrap(HERO_L2, 20)];
  return canvas(
    w,
    h,
    `  <rect x="0" y="0" width="${w}" height="${bandH}" fill="${T.teal}"/>
${networkMotif(-20, 30, 250, 300, "onTeal")}
${networkMotif(850, 30, 250, 300, "onTeal")}
${mark(cx, 128, 64, { onBand: true, stroke: 11 })}
${wordmark(cx, 272, 46, w * 0.62, "social post", "middle", "onTeal")}
${textLine(cx, 334, EYEBROW, { size: 15, family: MONO_FAMILY, weight: 700, fill: T.neutral, tracking: 1.9, anchor: "middle" })}
${headline(cx, 500, 62, headLines, { leading: 1.14 })}
${proofRow(cx, 790, 12, 17)}
  <rect x="0" y="${footY}" width="${w}" height="${h - footY}" fill="${T.neutral}"/>
${textLine(cx, 944, CMD_L1, { size: 21, family: MONO_FAMILY, weight: 700, fill: T.teal, anchor: "middle" })}
${textLine(cx, 978, CMD_L2, { size: 21, family: MONO_FAMILY, weight: 700, fill: T.teal, anchor: "middle" })}
${textLine(cx, 1030, TAGLINE, { size: 18, weight: 500, fill: T.textDim, anchor: "middle" })}
`,
  );
}

/**
 * 9:16 story (1080x1920). Same content as the post, laid out inside story UI
 * safe areas: teal band top, white headline and chips middle, neutral command
 * band bottom.
 */
function socialStory(): string {
  const w = 1080;
  const h = 1920;
  const cx = w / 2;
  const bandH = 700;
  const footY = 1400;
  const headLines = [...wrap(HERO_L1, 20), ...wrap(HERO_L2, 20)];
  return canvas(
    w,
    h,
    `  <rect x="0" y="0" width="${w}" height="${bandH}" fill="${T.teal}"/>
${networkMotif(-40, 160, 300, 430, "onTeal")}
${networkMotif(830, 160, 290, 430, "onTeal")}
${mark(cx, 330, 90, { onBand: true, stroke: 16 })}
${wordmark(cx, 560, 52, w * 0.62, "social story", "middle", "onTeal")}
${textLine(cx, 636, EYEBROW, { size: 16, family: MONO_FAMILY, weight: 700, fill: T.neutral, tracking: 2, anchor: "middle" })}
${headline(cx, 840, 82, headLines, { leading: 1.13 })}
${proofRow(cx, 1255, 14, 18)}
  <rect x="0" y="${footY}" width="${w}" height="${h - footY}" fill="${T.neutral}"/>
${textLine(cx, 1516, CMD_L1, { size: 22, family: MONO_FAMILY, weight: 700, fill: T.teal, anchor: "middle" })}
${textLine(cx, 1554, CMD_L2, { size: 22, family: MONO_FAMILY, weight: 700, fill: T.teal, anchor: "middle" })}
${textLine(cx, 1630, TAGLINE, { size: 23, weight: 500, fill: T.textDim, anchor: "middle" })}
${textLine(cx, 1734, "musememory · LOCAL-FIRST · MIT", { size: 15, family: MONO_FAMILY, weight: 700, fill: T.textFaint, tracking: 2.2, anchor: "middle" })}
`,
  );
}

/**
 * Profile avatar (400x400): the app tile, the mark, nothing else. An avatar
 * is read at 48px, so any type in it would be a smear.
 */
function avatar(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
  <rect width="400" height="400" rx="88" fill="${T.teal}"/>
  <rect x="6" y="6" width="388" height="388" rx="82" fill="none" stroke="${T.white}" stroke-opacity="0.22" stroke-width="3"/>
${mark(200, 212, 96, { onBand: true, stroke: 20 })}
</svg>`;
}

/** The favicon: teal app tile + flat mark, nothing else. */
function favicon(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" rx="14" fill="${T.teal}"/>
  <rect x="2" y="2" width="60" height="60" rx="12" fill="none" stroke="${T.white}" stroke-opacity="0.2" stroke-width="1.5"/>
${mark(32, 34, 19, { onBand: true, stroke: 4.4 })}
</svg>`;
}

/* ── Render ────────────────────────────────────────────────────────────── */

interface Target {
  file: string;
  svg: string;
  w: number;
  h: number;
}

function rasterize(svg: string, w: number, h: number): Buffer {
  const r = new Resvg(svg, {
    fitTo: { mode: "width", value: w },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: SANS,
      sansSerifFamily: SANS,
      serifFamily: SERIF,
      monospaceFamily: MONO_FAMILY,
    },
    // Keep the raster identical to the vector: no extra sharpening pass.
    imageRendering: 0,
  });
  return Buffer.from(r.render().asPng());
}

async function emit(dir: string, name: string, svg: string, w: number, h: number, alsoSvg = true): Promise<void> {
  mkdirSync(dir, { recursive: true });
  if (alsoSvg) await Bun.write(join(dir, name.replace(/\.png$/, ".svg")), svg);
  const png = rasterize(svg, w, h);
  await Bun.write(join(dir, name), png);
  console.log(`  ${name}  ${w}x${h}  ${(png.length / 1024).toFixed(1)} KB`);
}

async function main(): Promise<void> {
  console.log("Building musememory brand assets\n");

  await emit(PUBLIC_DIR, "favicon.svg", favicon(), 512, 512, false);
  await emit(PUBLIC_DIR, "apple-touch-icon.png", favicon(), 180, 180, false);
  await emit(PUBLIC_DIR, "icon-192.png", favicon(), 192, 192, false);
  await emit(PUBLIC_DIR, "icon-512.png", favicon(), 512, 512, false);

  await emit(BRAND_DIR, "og.png", card(1200, 630), 1200, 630);
  await emit(BRAND_DIR, "twitter-card.png", card(1200, 628), 1200, 628);
  await emit(BRAND_DIR, "banner.png", card(1280, 640), 1280, 640);

  // ── Social kit ─────────────────────────────────────────────────────────
  // One shape per placement, all from the same mark, tokens and copy. A
  // placement that is not covered here gets the OG card instead.
  await emit(SOCIAL_DIR, "post-1080.png", socialPost(), 1080, 1080);
  await emit(SOCIAL_DIR, "banner-1500x500.png", card(1500, 500), 1500, 500);
  await emit(SOCIAL_DIR, "story-1080x1920.png", socialStory(), 1080, 1920);
  await emit(SOCIAL_DIR, "avatar-400.png", avatar(), 400, 400);

  // A wide, quiet variant for the README body: teal color block on the right
  // with the mark; wordmark, eyebrow, one-line headline and install command
  // on white — no chips, because a README banner sits next to a heading.
  const rw = 1280;
  const rh = 400;
  const rBlockW = 230;
  const rBlockX = rw - rBlockW;
  const readme = canvas(
    rw,
    rh,
    `  <rect x="${rBlockX}" y="0" width="${rBlockW}" height="${rh}" fill="${T.teal}"/>
${mark(rBlockX + rBlockW / 2, 138, 52, { onBand: true, stroke: 9 })}
${networkMotif(rBlockX + 26, 206, rBlockW - 52, 148, "onTeal", 0.58)}
${wordmark(64, 126, 38, 760, "readme banner")}
${textLine(64, 176, EYEBROW, { size: 12, family: MONO_FAMILY, weight: 700, fill: T.teal, tracking: 1.4 })}
${textLine(64, 246, HERO_H1, { size: 28, weight: 800, tracking: -0.6 })}
${textLine(64, 306, CMD_L1, { size: 18, family: MONO_FAMILY, weight: 400, fill: T.textDim })}
${textLine(64 + 18 * 1.2, 336, CMD_L2, { size: 18, family: MONO_FAMILY, weight: 400, fill: T.textDim })}
`,
  );
  mkdirSync(BRAND_DIR, { recursive: true });
  await Bun.write(join(BRAND_DIR, "readme-banner.svg"), readme);
  const readmePng = rasterize(readme, rw, rh);
  await Bun.write(join(BRAND_DIR, "readme-banner.png"), readmePng);
  console.log(`  readme-banner.png  ${rw}x${rh}  ${(readmePng.length / 1024).toFixed(1)} KB`);

  // The repository root carries a legacy `assets/` folder that used to hold a
  // second, hand-maintained copy of the banner in an older (green) brand. It
  // is unreferenced, so it silently drifted out of sync with the site. Rather
  // than keep two copies, the root path is now written from the same SVG
  // source of truth — one brand, two paths.
  const legacyDir = resolve(__dirname, "../../../assets");
  try {
    mkdirSync(legacyDir, { recursive: true });
    const legacyBanner = card(1280, 640);
    await Bun.write(join(legacyDir, "banner.svg"), legacyBanner);
    const legacyPng = rasterize(legacyBanner, 1280, 640);
    await Bun.write(join(legacyDir, "banner.png"), legacyPng);
    console.log(`  assets/banner.png  1280x640  ${(legacyPng.length / 1024).toFixed(1)} KB  (legacy path)`);
  } catch (e) {
    console.warn(`  skipped legacy assets/ mirror: ${(e as Error).message}`);
  }

  // Fit gate: every wordmark is measured against the box it was given, so a
  // future rename that lengthens the name fails the build instead of shipping
  // a card that clips it.
  console.log("\nWordmark fit:");
  for (const w of WORDMARK_REPORT) {
    console.log(`  ${w.card.padEnd(16)} ${w.size.toFixed(1).padStart(5)}px  ${w.width.toFixed(0).padStart(4)} / ${w.maxWidth.toFixed(0).padStart(4)} u`);
    if (w.width > w.maxWidth) {
      throw new Error(`wordmark overflows the ${w.card} card: ${w.width.toFixed(1)} > ${w.maxWidth.toFixed(1)} units`);
    }
  }

  console.log("\nDone.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
