/**
 * Build the README showcase GIF.
 *
 * Pipeline: scene timeline → SVG frames (typing animation) → resvg PNG
 * (pure Rust, no system browser or rsvg-convert) → ffmpeg palettegen /
 * paletteuse → optimized GIF.
 *
 * This is intentionally NOT a screen recording. It renders from a declarative
 * scene list, so the output is deterministic, reproducible in CI, and diffable
 * in review. All command output below is copied verbatim from a real v4.0.0
 * Pure Blood CLI session (see the header of each scene for the command that
 * produced it).
 *
 * Usage:
 *   bun run apps/website/scripts/build-readme-gif.ts
 *   FFMPEG=/path/to/ffmpeg FFPROBE=/path/to/ffprobe bun run build:gif
 */
import { Resvg } from "@resvg/resvg-js";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const siteDir = resolve(here, "..");
const repoDir = resolve(siteDir, "..", "..");
const outGif = join(repoDir, "assets", "muse-memory-demo.gif");
const workDir = join(siteDir, ".gif-build");
const fontDir = join(siteDir, "src", "assets", "fonts");

// --- Brand tokens (mirrors apps/website/src/styles/global.css) --------------
const C = {
  bg: "#FFFFFF",
  panel: "#FFFFFF",
  raised: "#E4F0F1",
  line: "#D5E5E6",
  lineStrong: "#9FBFBF",
  text: "#1F2A2E",
  dim: "#3E4F55",
  faint: "#566A70",
  teal: "#1C5D5F",
  tealDeep: "#156152",
  green: "#278968",
  purple: "#AE6EC4",
  mint: "#65B8A2",
  navy: "#283338",
};

const W = 1000;
const H = 460;
const FS = 15; // font-size
const CW = 9; // monospace advance width (Space Mono ~0.6em)
const LH = 21; // line-height
const PAD = 26;
const TITLEBAR = 46;
/** Prompt occupies 5 columns at the left; wrapped lines align under it.
 *  Space Mono 15px bold advances slightly wider than 9px, so keep generous
 *  right-edge breathing room inside the rounded window border (x=986). */
const CMD_X = PAD + CW * 5;
const COLS = Math.floor((W - 44 - CMD_X) / 9.6);
const TOP = TITLEBAR + PAD + 6;
/** Hard cap on rendered lines — anything beyond scrolls off like a real terminal. */
const MAX_LINES = Math.floor((H - 74 - TOP) / LH);
const FOOT_Y = H - 54;

const SANS = "Public Sans";
const MONO = "Space Mono";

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
].map((f) => join(fontDir, f));

/** The v4 install command, wrapped for display at the GitHub URL host. */
const CMD_L1 = "$ curl -fsSL https://raw.githubusercontent.com/";
const CMD_L2 = "harshsinghmp/musememory/main/blood/install.sh | sh";

// --- Types ------------------------------------------------------------------
type LineKind = "cmd" | "out" | "dim" | "cyan" | "ok" | "warn" | "accent" | "blank" | "rule";
interface Line {
  kind: LineKind;
  text: string;
}
interface Scene {
  /** Terminal lines to append (typed one at a time). */
  lines: Line[];
  /** Frames to hold on the finished scene before moving on. */
  hold?: number;
  /** Caption shown under the window. */
  caption?: string;
}

// Real IDs/output captured from a live v4.0.0 session in /tmp/opencode/muse-v4-capture.
const CAPTURE_ID = "m_ts_1798639821_7b7b727160";

const SCENES: Scene[] = [
  {
    // musememory --version
    lines: [
      { kind: "cmd", text: "musememory --version" },
      {
        kind: "cyan",
        text: "musememory v4.0.0 (blood 0.0.26, schema v1/1001, 12 lean tools, 3 profiles)",
      },
    ],
    hold: 34,
    caption: "musememory --version — one native binary, zero runtime",
  },
  {
    // musememory connect claude-code --profile core
    lines: [
      { kind: "cmd", text: "musememory connect claude-code --profile core" },
      { kind: "out", text: "{" },
      { kind: "out", text: '  "mcpServers": {' },
      { kind: "out", text: '    "musememory": {' },
      { kind: "out", text: '      "command": "memory",' },
      { kind: "out", text: '      "args": ["mcp"],' },
      { kind: "out", text: '      "env": {' },
      { kind: "out", text: '        "MUSE_MCP_PROFILE": "core"' },
      { kind: "out", text: "      }" },
      { kind: "out", text: "    }" },
      { kind: "out", text: "  }" },
      { kind: "out", text: "}" },
      {
        kind: "dim",
        text: "// platform: claude-code | profile: core (11 lean tools)",
      },
    ],
    hold: 44,
    caption: "musememory connect — least-privilege MCP wiring",
  },
  {
    // musememory memory capture --title "Payment retry policy" --content "..."
    lines: [
      {
        kind: "cmd",
        text:
          'musememory memory capture --title "Payment retry policy" ' +
          '--content "Retry logic must use exponential backoff with jitter, capped at 5 attempts."',
      },
      {
        kind: "ok",
        text: `Captured memory ${CAPTURE_ID} (status=candidate)`,
      },
    ],
    hold: 40,
    caption: "memory capture — Vibeguard scans the write",
  },
  {
    // musememory memory search "payment retry"
    // musememory memory context --query "payment retry"
    lines: [
      { kind: "cmd", text: 'musememory memory search "payment retry"' },
      {
        kind: "out",
        text: `- ${CAPTURE_ID}: Payment retry policy (default)`,
      },
      { kind: "cmd", text: 'musememory memory context --query "payment retry"' },
      {
        kind: "out",
        text: `- ${CAPTURE_ID}: Payment retry policy (default)`,
      },
    ],
    hold: 42,
    caption: "memory search / context — the note comes back next session",
  },
  {
    // musememory doctor
    lines: [
      { kind: "cmd", text: "musememory doctor" },
      {
        kind: "out",
        text: "musememory doctor (blood 0.0.26, 12 lean tools, 3 profiles)",
      },
      { kind: "out", text: "  store: ./.memory (exists=true)" },
      {
        kind: "out",
        text: "  db: ./.memory/memory.blood.db (user_version=1001, memories=1)",
      },
      { kind: "cyan", text: "[PERMISSIONS]" },
      { kind: "dim", text: "  status: ok (mask::none)" },
      { kind: "cyan", text: "[SECURITY]" },
      { kind: "dim", text: "  crypto_audit: audited (OpenSSL 3 libcrypto via FFI)" },
      { kind: "ok", text: "RESULT: HEALTHY" },
    ],
    hold: 48,
    caption: "musememory doctor — store, permissions, crypto audit",
  },
  {
    // musememory site build --out ./dist
    lines: [
      { kind: "cmd", text: "musememory site build --out ./dist" },
      { kind: "ok", text: "site built: 10 files (68584 bytes) -> ./dist" },
    ],
    hold: 38,
    caption: "musememory site build — 10 plain files, no JS toolchain",
  },
];

// --- Render helpers ---------------------------------------------------------
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function wrap(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    if (raw.length <= COLS) {
      out.push(raw);
      continue;
    }
    let rest = raw;
    while (rest.length > COLS) {
      let cut = rest.lastIndexOf(" ", COLS);
      if (cut <= 0) cut = COLS;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut).replace(/^\s+/, "");
    }
    out.push(rest);
  }
  return out;
}

/** Convert a scene line (possibly multi-line) into wrapped physical lines. */
function physical(line: Line): { kind: LineKind; text: string }[] {
  return wrap(line.text).map((text) => ({ kind: line.kind, text }));
}

function colorFor(kind: LineKind): string {
  switch (kind) {
    case "cmd":
      return C.text;
    case "out":
      return C.dim;
    case "dim":
      return C.faint;
    case "cyan":
      return C.teal;
    case "ok":
      return C.green;
    case "warn":
      return C.purple;
    case "accent":
      return C.purple;
    case "rule":
      return C.line;
    default:
      return C.dim;
  }
}

function frameSvg(allBuffer: { kind: LineKind; text: string }[], caption?: string): string {
  const body: string[] = [];
  // Scroll: keep only the tail that fits above the footer.
  const buffer = allBuffer.slice(-MAX_LINES);

  buffer.forEach((line, i) => {
    const y = TOP + i * LH;
    if (line.kind === "rule") {
      body.push(
        `<rect x="${PAD}" y="${y - 11}" width="${W - PAD * 2}" height="1" fill="${C.line}"/>`,
      );
      return;
    }
    // Prompt marker only on the first line of each cmd block.
    const isCmdStart = line.kind === "cmd" && (i === 0 || buffer[i - 1].kind !== "cmd");
    if (isCmdStart) {
      body.push(
        `<text x="${PAD}" y="${y}" font-family="${MONO}" font-size="${FS}" fill="${C.teal}">$</text>`,
        `<text x="${PAD + CW * 2}" y="${y}" font-family="${MONO}" font-size="${FS}" fill="${C.faint}">~</text>`,
      );
    }
    const tx = isCmdStart ? CMD_X : PAD + CW * 2;
    const weight = line.kind === "cmd" || line.kind === "accent" ? 700 : 400;
    body.push(
      `<text x="${tx}" y="${y}" font-family="${MONO}" font-size="${FS}" font-weight="${weight}" ` +
        `fill="${colorFor(line.kind)}" xml:space="preserve">${esc(line.text)}</text>`,
    );
  });

  // Block cursor.
  const last = buffer.length ? buffer[buffer.length - 1] : null;
  if (last && last.kind === "cmd") {
    const i = buffer.length - 1;
    const isCmdStart = i === 0 || buffer[i - 1].kind !== "cmd";
    const y = TOP + i * LH;
    const tx = isCmdStart ? CMD_X : PAD + CW * 2;
    const x = tx + last.text.length * CW;
    body.push(
      `<rect x="${x}" y="${y - FS + 3}" width="${CW - 1}" height="${FS}" fill="${C.teal}" opacity="0.8"/>`,
    );
  }

  // In-window footer: rule + caption + brand, so short scenes still look composed.
  const captionSvg =
    `<line x1="${PAD}" y1="${FOOT_Y}" x2="${W - PAD}" y2="${FOOT_Y}" stroke="${C.line}"/>` +
    `<text x="${PAD}" y="${FOOT_Y + 24}" font-family="${MONO}" font-size="13" fill="${C.dim}">${esc(caption ?? "")}</text>` +
    `<text x="${W - PAD}" y="${FOOT_Y + 24}" text-anchor="end" font-family="${MONO}" font-size="13" fill="${C.faint}">musememory v4.0.0 · zero daemons</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${C.bg}"/>
  <rect x="14" y="10" width="${W - 28}" height="${H - 20}" rx="8" fill="${C.panel}" stroke="${C.line}"/>
  <path d="M14 18a8 8 0 0 1 8-8h${W - 28 - 16}a8 8 0 0 1 8 8v${TITLEBAR - 18}H14z" fill="${C.raised}"/>
  <line x1="14" y1="${TITLEBAR}" x2="${W - 14}" y2="${TITLEBAR}" stroke="${C.line}"/>
  <circle cx="38" cy="24" r="5" fill="${C.purple}"/>
  <circle cx="57" cy="24" r="5" fill="${C.mint}"/>
  <circle cx="76" cy="24" r="5" fill="${C.green}"/>
  <text x="${W / 2}" y="28" text-anchor="middle" font-family="${MONO}" font-size="12" fill="${C.faint}">~/payments — musememory</text>
  ${body.join("\n  ")}
  ${captionSvg}
</svg>`;
}

function assertLayout(): void {
  // Measure the WRAPPED lines that actually get drawn, not the raw source text
  // (a scene line may embed newlines and be far wider than one terminal row).
  let widest = 0;
  let widestText = "";
  for (const scene of SCENES) {
    for (const line of scene.lines) {
      for (const part of physical(line)) {
        if (part.text.length > widest) {
          widest = part.text.length;
          widestText = part.text;
        }
      }
    }
  }
  const rightEdge = CMD_X + widest * CW;
  if (rightEdge > W - 20) {
    throw new Error(
      `line overflows canvas: ${widest} chars -> x=${rightEdge} > ${W - 20}\n  "${widestText}"`,
    );
  }
  for (const scene of SCENES) {
    const rows = scene.lines.reduce((a, l) => a + physical(l).length, 0);
    if (rows > MAX_LINES) {
      throw new Error(
        `scene "${scene.caption}" renders ${rows} rows but only ${MAX_LINES} fit; shorten it`,
      );
    }
  }
}

/** Flat M mark, matching the brand assets (teal structure, plum/mint peaks). */
function markSvg(cx: number, cy: number, s: number, stroke: number): string {
  const pts: Array<[number, number]> = [
    [-1, 0.62],
    [-0.52, -0.66],
    [0, 0.22],
    [0.52, -0.66],
    [1, 0.62],
  ];
  const px = (x: number) => cx + x * s;
  const py = (y: number) => cy + y * s;
  const pointStr = pts.map(([x, y]) => `${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(" ");
  const r = s * 0.12;
  return `<g>
    <polyline points="${pointStr}" fill="none" stroke="${C.teal}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${px(-1).toFixed(1)}" cy="${py(0.62).toFixed(1)}" r="${r.toFixed(1)}" fill="${C.teal}"/>
    <circle cx="${px(-0.52).toFixed(1)}" cy="${py(-0.66).toFixed(1)}" r="${r.toFixed(1)}" fill="${C.purple}"/>
    <circle cx="${px(0.52).toFixed(1)}" cy="${py(-0.66).toFixed(1)}" r="${r.toFixed(1)}" fill="${C.green}"/>
    <circle cx="${px(1).toFixed(1)}" cy="${py(0.62).toFixed(1)}" r="${r.toFixed(1)}" fill="${C.teal}"/>
    <circle cx="${px(0).toFixed(1)}" cy="${py(0.22).toFixed(1)}" r="${(r * 1.35).toFixed(1)}" fill="${C.navy}"/>
  </g>`;
}

function endCardSvg(): string {
  const cx = W / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${C.bg}"/>
  <rect width="${W}" height="10" fill="${C.teal}"/>
  ${markSvg(cx, 98, 34, 5.4)}
  <text x="${cx}" y="196" text-anchor="middle" font-family="${SANS}" font-size="40" font-weight="800" letter-spacing="-1.2" fill="${C.text}">muse<tspan fill="${C.green}">memory</tspan></text>
  <text x="${cx}" y="230" text-anchor="middle" font-family="${SANS}" font-size="16" font-weight="500" fill="${C.dim}">One native binary. Zero daemons. Local-first memory.</text>
  <text x="${cx}" y="258" text-anchor="middle" font-family="${MONO}" font-size="12" fill="${C.teal}">12 lean MCP tools · 3 profiles · 2 ms cold start · MIT</text>
  <rect x="${cx - 320}" y="282" width="640" height="76" rx="12" fill="${C.raised}"/>
  <text x="${cx}" y="314" text-anchor="middle" font-family="${MONO}" font-size="16" font-weight="700" fill="${C.teal}">${esc(CMD_L1)}</text>
  <text x="${cx}" y="340" text-anchor="middle" font-family="${MONO}" font-size="16" font-weight="700" fill="${C.teal}">${esc(CMD_L2)}</text>
  <text x="${cx}" y="410" text-anchor="middle" font-family="${MONO}" font-size="12" fill="${C.faint}">github.com/harshsinghmp/musememory · MIT</text>
</svg>`;
}

// --- Timeline ---------------------------------------------------------------
type Frame = { svg: string; hold: number };

function buildTimeline(): Frame[] {
  const frames: Frame[] = [];
  let buffer: { kind: LineKind; text: string }[] = [];

  for (const scene of SCENES) {
    // Continuous session: output accumulates like a real terminal and scrolls
    // once it exceeds MAX_LINES, so the window is never half-empty.
    for (const line of scene.lines) {
      const parts = physical(line);
      for (const part of parts) {
        // Type the current line in place (one frame per chunk), then commit it
        // to the scrollback on the final frame. Nothing is duplicated.
        const total = part.text.length;
        if (total === 0) {
          buffer = [...buffer, { kind: part.kind, text: "" }];
          frames.push({ svg: frameSvg(buffer, scene.caption), hold: 1 });
          continue;
        }
        const chunk = part.kind === "cmd" ? 3 : Math.max(1, Math.ceil(total / 6));
        for (let c = chunk; c < total; c += chunk) {
          frames.push({
            svg: frameSvg([...buffer, { kind: part.kind, text: part.text.slice(0, c) }], scene.caption),
            hold: 1,
          });
        }
        buffer = [...buffer, { kind: part.kind, text: part.text }];
        frames.push({ svg: frameSvg(buffer, scene.caption), hold: 1 });
      }
    }
    frames.push({ svg: frameSvg(buffer, scene.caption), hold: scene.hold ?? 30 });
  }

  frames.push({ svg: endCardSvg(), hold: 75 });
  return frames;
}

// --- Tooling ----------------------------------------------------------------
/** Locate ffmpeg/ffprobe: env override first, then PATH. */
function tool(name: string): string {
  const override = process.env[name.toUpperCase()];
  if (override && existsSync(override)) return override;
  for (const dir of (process.env.PATH || "").split(":")) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Install ${name} or set ${name.toUpperCase()}=/path/to/${name}.`);
}

function run(bin: string, args: string[], cwd = siteDir): string {
  return execFileSync(bin, args, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString();
}

/** Raster a frame SVG with resvg using the vendored static TTF faces. */
function rasterize(svg: string): Buffer {
  const r = new Resvg(svg, {
    fitTo: { mode: "width", value: W },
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
  return Buffer.from(r.render().asPng());
}

// --- Main -------------------------------------------------------------------
const ffmpeg = tool("ffmpeg");
const ffprobe = tool("ffprobe");

console.log("== clean ==");
if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
mkdirSync(join(repoDir, "assets"), { recursive: true });

const timeline = buildTimeline();
assertLayout();
console.log(`  layout ok: max ${MAX_LINES} lines/frame, ${COLS} cols`);
console.log(`== timeline: ${timeline.length} frames ==`);

const fps = 25;
console.log("== rasterize ==");
const pngDir = join(workDir, "png");
mkdirSync(pngDir, { recursive: true });
const svgDir = join(workDir, "svg");
mkdirSync(svgDir, { recursive: true });
timeline.forEach((f, i) => {
  const name = `f${String(i).padStart(4, "0")}.svg`;
  writeFileSync(join(svgDir, name), f.svg, "utf8");
  writeFileSync(join(pngDir, name.replace(/\.svg$/, ".png")), rasterize(f.svg));
});
console.log(`  rendered ${timeline.length} PNGs`);

console.log("== sequence ==");
const seqDir = join(workDir, "seq");
mkdirSync(seqDir, { recursive: true });
let seq = 0;
timeline.forEach((f, i) => {
  const src = join(pngDir, `f${String(i).padStart(4, "0")}.png`);
  for (let n = 0; n < f.hold; n++) {
    seq += 1;
    linkSync(src, join(seqDir, `${String(seq).padStart(5, "0")}.png`));
  }
});
const seconds = seq / fps;
console.log(`  ${seq} output frames = ${seconds.toFixed(2)}s @ ${fps}fps`);
if (seconds > 45 || seconds < 5) {
  throw new Error(`unexpected GIF duration ${seconds.toFixed(2)}s (want 5-45s)`);
}

console.log("== encode ==");
const palettePng = join(workDir, "palette.png");
run(ffmpeg, [
  "-y", "-v", "error",
  "-framerate", String(fps),
  "-i", join(seqDir, "%05d.png"),
  "-vf", `scale=${W}:${H}:flags=lanczos,palettegen=stats_mode=diff:max_colors=192`,
  palettePng,
]);
run(ffmpeg, [
  "-y", "-v", "error",
  "-framerate", String(fps),
  "-i", join(seqDir, "%05d.png"),
  "-i", palettePng,
  "-lavfi", `scale=${W}:${H}:flags=lanczos[x];[x][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle`,
  "-loop", "0",
  outGif,
]);

console.log("== verify ==");
const kb = statSync(outGif).size / 1024;
if (kb > 6000) throw new Error(`GIF too large for a README: ${kb.toFixed(0)} KB`);
// GIF carries no duration metadata; count decoded frames instead.
const counted = JSON.parse(
  run(ffprobe, [
    "-v", "error",
    "-count_frames",
    "-select_streams", "v:0",
    "-show_entries", "stream=nb_read_frames,width,height",
    "-of", "json",
    outGif,
  ]),
);
const vs = counted.streams?.[0] ?? {};
const framesOut = Number(vs.nb_read_frames ?? 0);
if (vs.width !== W || vs.height !== H) {
  throw new Error(`unexpected dimensions ${vs.width}x${vs.height}`);
}
if (framesOut !== seq) {
  throw new Error(`frame count mismatch: expected ${seq}, got ${framesOut}`);
}
console.log(`  ${outGif}`);
console.log(`  ${kb.toFixed(0)} KB, ${framesOut} frames = ${(framesOut / fps).toFixed(2)}s @ ${fps}fps, ${W}x${H}`);
console.log("== done ==");
process.exit(0);
