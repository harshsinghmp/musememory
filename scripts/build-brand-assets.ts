/**
 * Builds every musememory public brand and social preview asset from one
 * source of truth: the dark blood system.
 *
 * Theme: #090909 canvas, #131211 panels, #242424 hairlines, #f0f0f0 text,
 * #8a8a8a muted copy, and #dc1f3a / #ff4258 blood-red accents. Public Sans +
 * Space Mono, flat surfaces, no shadows or gradients, five-node M mark.
 *
 * Copy is timeless. Release versions, tool counts, profile counts, and test
 * counts are intentionally omitted from brand assets unless explicitly asked.
 * Quantitative claims belong in docs/claims files, not baked into art.
 *
 * Usage: bun run scripts/build-brand-assets.ts
 *
 * Outputs:
 *   assets/brand/og.svg|png                1200x630 website Open Graph card
 *   assets/brand/twitter-card.svg|png      1200x628 X/Twitter summary card
 *   assets/brand/banner.svg|png            1280x640 banner
 *   assets/brand/readme-banner.svg|png     1280x400 README banner
 *   assets/brand/social/post-1080.svg|png  1080x1080 square post
 *   assets/brand/social/banner-1500x500.svg|png  1500x500 cover
 *   assets/brand/social/story-1080x1920.svg|png  1080x1920 story
 *   assets/brand/social/avatar-400.svg|png       400x400 profile tile
 *   assets/brand/favicon.svg, apple-touch-icon.png, icon-192.png, icon-512.png
 *   assets/banner.svg|png                  1280x640 repository banner mirror
 *   assets/social/github-repo-card.svg|png 1280x640 GitHub social preview
 *
 * Rendered deterministically with resvg from the bundled static TTF faces.
 */
import { Resvg } from "@resvg/resvg-js";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = resolve(__dirname, "../assets");
const BRAND_DIR = join(ASSETS_DIR, "brand");
const SOCIAL_KIT_DIR = join(BRAND_DIR, "social");
const SOCIAL_CARDS_DIR = join(ASSETS_DIR, "social");
const FONT_DIR = join(ASSETS_DIR, "fonts");

const SANS = "Public Sans";
const MONO = "Space Mono";

const FONT_FILES = [
  "public-sans-400.ttf",
  "public-sans-500.ttf",
  "public-sans-600.ttf",
  "public-sans-700.ttf",
  "public-sans-800.ttf",
  "space-mono-400.ttf",
  "space-mono-700.ttf",
  "stix-two-text-400.ttf",
].map((f) => join(FONT_DIR, f));

const C = {
  bg: "#090909",
  panel: "#131211",
  panel2: "#0f0e0d",
  line: "#242424",
  lineStrong: "#3a3938",
  text: "#f0f0f0",
  soft: "#d4d4d4",
  muted: "#8a8a8a",
  red: "#dc1f3a",
  redHover: "#ff4258",
  redDeep: "#c4162f",
  white: "#ffffff",
} as const;

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function text(
  x: number,
  y: number,
  value: string,
  opts: {
    size: number;
    fill?: string;
    family?: "sans" | "mono";
    weight?: number;
    anchor?: "start" | "middle" | "end";
    spacing?: number;
  },
): string {
  const family = opts.family === "mono" ? `'${MONO}'` : `'${SANS}'`;
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${family}" font-size="${opts.size.toFixed(1)}" font-weight="${opts.weight ?? 400}" fill="${opts.fill ?? C.text}" text-anchor="${opts.anchor ?? "start"}" letter-spacing="${opts.spacing ?? 0}">${esc(value)}</text>`;
}

function rect(x: number, y: number, w: number, h: number, fill: string, extra = ""): string {
  return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" ${extra}/>`;
}

function line(x1: number, y1: number, x2: number, y2: number, stroke = C.line, width = 1): string {
  return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${stroke}" stroke-width="${width}"/>`;
}

/** The five-node M mark. Flat, no gradients, red on dark. */
function mark(x: number, y: number, size: number, color = C.redHover): string {
  const k = size / 64;
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${k.toFixed(4)})">
    <polyline points="8,52 20,17 32,39 44,17 56,52" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="8" cy="52" r="6" fill="${color}"/>
    <circle cx="20" cy="17" r="6" fill="${C.red}"/>
    <circle cx="44" cy="17" r="6" fill="${C.red}"/>
    <circle cx="56" cy="52" r="6" fill="${color}"/>
    <circle cx="32" cy="39" r="7.5" fill="${C.red}"/>
  </g>`;
}

function wordmark(x: number, y: number, size: number, anchor: "start" | "middle" = "start"): string {
  return text(x, y, "musememory", {
    size,
    fill: C.redHover,
    weight: 800,
    anchor,
    spacing: -size * 0.025,
  });
}

function brandLockup(x: number, y: number, size = 34): string {
  return `${mark(x, y - size * 0.92, size * 1.16)}${wordmark(x + size * 1.45, y, size)}`;
}

function eyebrow(x: number, y: number, value: string, size = 14, anchor: "start" | "middle" | "end" = "start"): string {
  return text(x, y, value, { size, fill: C.muted, family: "mono", weight: 700, spacing: size * 0.16, anchor });
}

function shell(w: number, h: number, body: string, opts: { topRule?: boolean } = {}): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  ${rect(0, 0, w, h, C.bg)}
  ${opts.topRule === false ? "" : rect(0, 0, w, Math.max(5, Math.round(h * 0.009)), C.red)}
${body}
</svg>`;
}

function clampPx(n: number): number {
  return Math.max(0, n);
}

/** Chat panel shared by landscape, square, and story cards. */
function rememberedPanel(x: number, y: number, w: number, h: number): string {
  const pad = w * 0.065;
  const inner = w - pad * 2;
  const scale = Math.min(w / 420, h / 430);
  const headY = y + 38 * scale;
  const lineY = y + 52 * scale;
  const qSize = 15 * scale;
  const aSize = 12.5 * scale;
  const row1 = y + 88 * scale;
  const rowGap = 48 * scale;
  const blockY = y + h - 140 * scale;
  const blockH = 112 * scale;
  const questions = [
    ["where is the auth schema?", "remembered."],
    ["which table is read-only?", "remembered."],
    ["why did we reject RS256?", "remembered."],
  ];
  const rows = questions
    .map(([q, a], i) => {
      const base = row1 + i * rowGap;
      return (
        text(x + pad, base, ">", { size: qSize, fill: C.redHover, family: "mono", weight: 700 }) +
        text(x + pad + 24 * scale, base, q!, { size: qSize, fill: C.soft, family: "mono" }) +
        text(x + pad + 24 * scale, base + 20 * scale, a!, {
          size: aSize,
          fill: C.redHover,
          family: "mono",
          weight: 700,
          spacing: 0.4,
        })
      );
    })
    .join("\n");
  return `${rect(x, y, w, h, C.panel, `stroke="${C.line}" stroke-width="1"`)}
  ${rect(x, y, w, Math.max(3, 3 * scale), C.red)}
  ${text(x + pad, headY, "# next session", { size: 15 * scale, fill: C.muted, family: "mono" })}
  ${text(x + w - pad, headY, "same questions", { size: 12.5 * scale, fill: C.muted, family: "mono", anchor: "end" })}
  ${line(x + pad, lineY, x + w - pad, lineY)}
  ${rows}
  ${rect(x + pad, blockY, inner, blockH, C.red)}
  ${text(x + pad + 22 * scale, blockY + 50 * scale, "REMEMBERED.", {
    size: 23 * scale,
    fill: C.white,
    family: "mono",
    weight: 700,
    spacing: 0.4,
  })}
  ${text(x + pad + 22 * scale, blockY + 80 * scale, "cited hot facts / local store", {
    size: 12.5 * scale,
    fill: C.white,
    family: "mono",
  })}
  ${text(x + pad + 22 * scale, blockY + 100 * scale, "secret scanning / no daemons", {
    size: 12.5 * scale,
    fill: C.white,
    family: "mono",
  })}`;
}

/** Proof chips, qualitative and timeless. */
const CHIPS = ["native binary", "written in Blood", "local store", "MIT"] as const;

function chipWidth(label: string, size: number): number {
  return label.length * size * 0.64 + size * 1.7;
}

function chipsRow(x: number, y: number, size: number, maxWidth: number): string {
  let cursor = x;
  const items: string[] = [];
  for (const label of CHIPS) {
    const w = chipWidth(label, size);
    if (cursor + w > x + maxWidth) break;
    items.push(
      `${rect(cursor, y - size * 1.35, w, size * 2.5, C.panel2, `stroke="${C.lineStrong}" stroke-width="1"`)}
      ${rect(cursor + size * 0.55, y - size * 0.18, size * 0.36, size * 0.36, C.redHover)}
      ${text(cursor + size * 1.15, y + size * 0.32, label, { size, fill: C.soft, family: "mono", weight: 700 })}`,
    );
    cursor += w + size * 0.6;
  }
  return items.join("\n");
}

function stampBlock(x: number, y: number, w: number, h: number, label: string, size: number): string {
  return `${rect(x, y, w, h, C.red)}
  ${text(x + w / 2, y + h * 0.7, label, {
    size,
    fill: C.white,
    family: "mono",
    weight: 700,
    anchor: "middle",
    spacing: -size * 0.03,
  })}`;
}

/**
 * Landscape preview card used for OG, Twitter, GitHub, and wide banners.
 * 1200x630, 1200x628, 1280x640, 1500x500, and 1280x640 GitHub all share this
 * grid so the brand reads as one system.
 */
function landscapeCard(
  w: number,
  h: number,
  opts: { url: string; showRepo?: boolean; compact?: boolean } = { url: "harshsinghmp.github.io/musememory/" },
): string {
  const pad = w * 0.05;
  const s = h / 630;
  const panelW = w * 0.35;
  const panelX = w - pad - panelW;
  const panelY = h * 0.22;
  const panelH = h * 0.64;
  const contentW = panelX - pad - w * 0.035;
  const headSize = Math.min(w * 0.055, h * 0.105);
  const stampW = headSize * 4.6;
  const stampH = headSize * 1.22;
  const head1Y = h * 0.39;
  const head2Y = head1Y + headSize * 1.06;
  const stampX = pad;
  const stampY = head2Y - stampH * 0.78;
  const sub1Y = h * 0.68;
  const sub2Y = sub1Y + 28 * s;
  const chipY = h * 0.81;
  const footerLineY = h * 0.875;
  const urlY = h * 0.945;

  return shell(
    w,
    h,
    `${brandLockup(pad, h * 0.105, 31 * s)}
  ${eyebrow(w - pad, h * 0.095, "WRITTEN IN BLOOD", 13 * s, "end")}
  ${line(pad, h * 0.145, w - pad, h * 0.145)}
  ${eyebrow(pad, h * 0.225, "LOCAL-FIRST MEMORY FOR AI CODING AGENTS", 12 * s)}
  ${text(pad, head1Y, "YOUR AGENT", { size: headSize, fill: C.text, family: "mono", weight: 700, spacing: -headSize * 0.03 })}
  ${stampBlock(stampX, stampY, stampW, stampH, "FORGETS.", headSize)}
  ${text(pad, sub1Y, "Give it a local-first memory that lasts.", { size: 24 * s, fill: C.soft, weight: 600, spacing: -0.2 })}
  ${text(pad, sub2Y, "Cited hot facts. Secret scanning. No cloud account.", { size: 17 * s, fill: C.muted, weight: 500 })}
  ${chipsRow(pad, chipY, 12 * s, contentW)}
  ${line(pad, footerLineY, panelX - w * 0.035, footerLineY)}
  ${text(pad, urlY, opts.url, { size: 14 * s, fill: C.redHover, family: "mono", weight: 700 })}
  ${text(w - pad, urlY, opts.showRepo ? "written in Blood" : "local-first", { size: 12.5 * s, fill: C.muted, family: "mono", anchor: "end" })}
  ${rememberedPanel(panelX, panelY, panelW, panelH)}`,
  );
}

/** 1280x400 README banner: quieter, no panel. */
function readmeBanner(): string {
  const w = 1280;
  const h = 400;
  const pad = 64;
  const blockW = 240;
  const blockX = w - blockW;
  return shell(
    w,
    h,
    `${rect(blockX, 0, blockW, h, C.red)}
  ${rect(blockX, 0, 6, h, C.redDeep)}
  ${mark(blockX + blockW / 2 - 28, 96, 56, C.white)}
  ${text(blockX + blockW / 2, 208, "WRITTEN", { size: 26, fill: C.white, family: "mono", weight: 700, anchor: "middle", spacing: 1 })}
  ${text(blockX + blockW / 2, 242, "IN BLOOD.", { size: 26, fill: C.white, family: "mono", weight: 700, anchor: "middle", spacing: 1 })}
  ${eyebrow(blockX + blockW / 2, 300, "LOCAL-FIRST", 11, "middle")}
  ${text(blockX + blockW / 2, 326, "STAYS ON YOUR MACHINE", { size: 10, fill: C.white, family: "mono", anchor: "middle", spacing: 1.1 })}
  ${brandLockup(pad, 96, 40)}
  ${eyebrow(pad, 150, "LOCAL-FIRST MEMORY FOR AI CODING AGENTS", 12)}
  ${text(pad, 232, "Your agent forgets.", { size: 40, fill: C.text, weight: 800, spacing: -0.8 })}
  ${text(pad, 282, "Give it a memory that lasts.", { size: 40, fill: C.text, weight: 800, spacing: -0.8 })}
  ${text(pad, 344, "$ curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh | sh", {
    size: 13.5,
    fill: C.muted,
    family: "mono",
  })}`,
  );
}

/** 1080x1080 square social post. */
function socialPost(): string {
  const w = 1080;
  const h = 1080;
  const pad = 74;
  return shell(
    w,
    h,
    `${brandLockup(pad, 118, 38)}
  ${eyebrow(w - pad, 106, "WRITTEN IN BLOOD", 14, "end")}
  ${line(pad, 168, w - pad, 168)}
  ${eyebrow(pad, 252, "LOCAL-FIRST MEMORY FOR AI CODING AGENTS", 14)}
  ${text(pad, 424, "YOUR AGENT", { size: 88, fill: C.text, family: "mono", weight: 700, spacing: -3.2 })}
  ${stampBlock(pad, 452, 418, 108, "FORGETS.", 88)}
  ${text(pad, 666, "Give it a local-first memory that lasts.", { size: 32, fill: C.soft, weight: 600, spacing: -0.3 })}
  ${text(pad, 716, "Cited hot facts. Secret scanning. No cloud account.", { size: 21, fill: C.muted })}
  ${chipsRow(pad, 798, 15, w - pad * 2)}
  ${rect(pad, 862, w - pad * 2, 132, C.red)}
  ${text(pad + 28, 922, "REMEMBERED.", { size: 30, fill: C.white, family: "mono", weight: 700, spacing: 0.6 })}
  ${text(pad + 28, 956, "cited hot facts / local store / secret scanning / no daemons", {
    size: 15,
    fill: C.white,
    family: "mono",
  })}
  `,
  );
}

/** 1080x1920 vertical story. */
function socialStory(): string {
  const w = 1080;
  const h = 1920;
  const pad = 88;
  const panelY = 1120;
  const panelH = 520;
  return shell(
    w,
    h,
    `${brandLockup(pad, 144, 44)}
  ${eyebrow(w - pad, 130, "WRITTEN IN BLOOD", 15, "end")}
  ${line(pad, 204, w - pad, 204)}
  ${eyebrow(pad, 396, "LOCAL-FIRST MEMORY FOR AI CODING AGENTS", 16)}
  ${text(pad, 618, "YOUR AGENT", { size: 112, fill: C.text, family: "mono", weight: 700, spacing: -4 })}
  ${stampBlock(pad, 654, 530, 136, "FORGETS.", 112)}
  ${text(pad, 920, "Give it a local-first memory", { size: 42, fill: C.soft, weight: 600, spacing: -0.4 })}
  ${text(pad, 976, "that lasts.", { size: 42, fill: C.soft, weight: 600, spacing: -0.4 })}
  ${text(pad, 1040, "Cited hot facts. Secret scanning. No cloud account.", { size: 24, fill: C.muted })}
  ${rememberedPanel(pad, panelY, w - pad * 2, panelH)}
  ${chipsRow(pad, 1728, 17, w - pad * 2)}
  ${line(pad, 1786, w - pad, 1786)}
  ${text(pad, 1844, "harshsinghmp.github.io/musememory/", { size: 18, fill: C.redHover, family: "mono", weight: 700 })}
  ${text(w - pad, 1844, "local-first / MIT", { size: 15, fill: C.muted, family: "mono", anchor: "end" })}
  `,
  );
}

/** 400x400 avatar tile; legible in a circular crop. */
function avatar(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
  ${rect(0, 0, 400, 400, C.bg)}
  ${rect(0, 0, 400, 8, C.red)}
  ${rect(34, 34, 332, 332, C.panel, `stroke="${C.lineStrong}" stroke-width="3"`)}
  ${mark(126, 132, 148)}
</svg>`;
}

/** Favicon/app icon: dark tile + red mark. */
function favicon(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="${C.bg}"/>
  <rect x="2" y="2" width="60" height="60" rx="12" fill="${C.panel}" stroke="${C.lineStrong}" stroke-width="1.5"/>
  <rect x="2" y="2" width="60" height="4" rx="2" fill="${C.red}"/>
  ${mark(22, 18, 31)}
</svg>`;
}

interface Target {
  dir: string;
  name: string;
  svg: string;
  w: number;
  h: number;
  alsoSvg?: boolean;
}

function rasterize(svg: string, w: number, h: number): Buffer {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: w },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: SANS,
      sansSerifFamily: SANS,
      serifFamily: "STIX Two Text",
      monospaceFamily: MONO,
    },
    imageRendering: 0,
  });
  return Buffer.from(resvg.render().asPng());
}

async function emit(t: Target): Promise<void> {
  mkdirSync(t.dir, { recursive: true });
  const cleanSvg = t.svg.replace(/[ \t]+$/gm, "");
  if (t.alsoSvg !== false) await Bun.write(join(t.dir, t.name.replace(/\.png$/, ".svg")), cleanSvg);
  const png = rasterize(cleanSvg, t.w, t.h);
  await Bun.write(join(t.dir, t.name), png);
  console.log(`  ${t.name.padEnd(24)} ${t.w}x${t.h}  ${(png.length / 1024).toFixed(1)} KB`);
}

async function main(): Promise<void> {
  console.log("Building musememory brand and social preview assets\n");

  const iconSvg = favicon();
  const targets: Target[] = [
    { dir: BRAND_DIR, name: "favicon.svg", svg: iconSvg, w: 512, h: 512, alsoSvg: false },
    { dir: BRAND_DIR, name: "apple-touch-icon.png", svg: iconSvg, w: 180, h: 180, alsoSvg: false },
    { dir: BRAND_DIR, name: "icon-192.png", svg: iconSvg, w: 192, h: 192, alsoSvg: false },
    { dir: BRAND_DIR, name: "icon-512.png", svg: iconSvg, w: 512, h: 512, alsoSvg: false },
    {
      dir: BRAND_DIR,
      name: "og.png",
      svg: landscapeCard(1200, 630, { url: "harshsinghmp.github.io/musememory/" }),
      w: 1200,
      h: 630,
    },
    {
      dir: BRAND_DIR,
      name: "twitter-card.png",
      svg: landscapeCard(1200, 628, { url: "harshsinghmp.github.io/musememory/" }),
      w: 1200,
      h: 628,
    },
    {
      dir: BRAND_DIR,
      name: "banner.png",
      svg: landscapeCard(1280, 640, { url: "harshsinghmp.github.io/musememory/" }),
      w: 1280,
      h: 640,
    },
    { dir: BRAND_DIR, name: "readme-banner.png", svg: readmeBanner(), w: 1280, h: 400 },
    { dir: SOCIAL_KIT_DIR, name: "post-1080.png", svg: socialPost(), w: 1080, h: 1080 },
    {
      dir: SOCIAL_KIT_DIR,
      name: "banner-1500x500.png",
      svg: landscapeCard(1500, 500, { url: "harshsinghmp.github.io/musememory/" }),
      w: 1500,
      h: 500,
    },
    { dir: SOCIAL_KIT_DIR, name: "story-1080x1920.png", svg: socialStory(), w: 1080, h: 1920 },
    { dir: SOCIAL_KIT_DIR, name: "avatar-400.png", svg: avatar(), w: 400, h: 400 },
    {
      dir: ASSETS_DIR,
      name: "banner.png",
      svg: landscapeCard(1280, 640, { url: "harshsinghmp.github.io/musememory/" }),
      w: 1280,
      h: 640,
    },
    {
      dir: SOCIAL_CARDS_DIR,
      name: "github-repo-card.png",
      svg: landscapeCard(1280, 640, {
        url: "github.com/harshsinghmp/musememory",
        showRepo: true,
      }),
      w: 1280,
      h: 640,
    },
  ];

  for (const t of targets) await emit(t);
  console.log("\nDone. Copy is timeless: no release versions or tool/profile counts are baked into assets.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
