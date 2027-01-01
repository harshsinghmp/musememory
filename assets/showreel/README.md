# Showreel and Demo Assets

This directory holds the committed media assets that are not part of the Pure Blood site build.

## 12-second showreel (v4.0.0 composition, retained)

- `showreel.mp4`: 1280x720, 30 fps, H.264, faststart, about 12 seconds. The composition and video are the v4.0.0 brand piece; the version card inside the video reads v4.0.0.
- `showreel-poster.png`: poster frame extracted at 9.6 seconds.
- `index.html`: deterministic composition. Every frame is a pure function of the `?t=<seconds>` query parameter.
- Source of truth: `scripts/build-showreel.ts`.
- Shared fonts: `assets/fonts/*.woff2`.
- Freshness hash: `assets/brand/.showreel-hash`, checked in CI with `bun run showreel:hash` and refreshed with `bun run showreel:hash:write` after a re-render.

Render locally (requires `ffmpeg`, `ffprobe`, and Chromium headless shell):

```bash
bunx playwright-core install chromium-headless-shell
bun run site:showreel
bun run showreel:hash:write
```

The composition is an original animation about a local-first memory lattice. It is not a screen recording. The copy follows the site's dark-blood era design guide and does not publish an agent count.

## README demo GIF

The committed `assets/muse-memory-demo.gif` is generated from a declarative terminal scene list by `scripts/build-readme-gif.ts` (resvg plus ffmpeg). Regenerate with:

```bash
bun run build:gif
```

Its work directory is `assets/.gif-build/` (gitignored). The legacy `v3.0.0` terminal recording script moved to [`docs/archive/legacy-typescript/showreel-demo-script.sh`](../../docs/archive/legacy-typescript/showreel-demo-script.sh) with the other retired TypeScript-era material.
