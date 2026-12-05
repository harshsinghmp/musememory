import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scanSecrets } from "../secrets.ts";

export interface CosineTopKHit {
  index: number;
  score: number;
}

export interface NativeCore {
  readonly libraryPath: string;
  cosineTopK(
    query: Float32Array,
    vectors: Float32Array,
    count: number,
    dims: number,
    k: number,
  ): CosineTopKHit[];
  sha256(data: Uint8Array | string): Uint8Array;
  scanSecrets(text: string): string[];
}

export function nativeLibraryFilename(platform: string = process.platform): string {
  if (platform === "win32") return "muse_core.dll";
  if (platform === "darwin") return "libmuse_core.dylib";
  return "libmuse_core.so";
}

function repoRootDir(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    // Handles both src/native/index.ts and bundled dist/index.js
    if (here.endsWith(`${join("src", "native")}`)) {
      return resolve(here, "../..");
    }
    if (here.endsWith("dist")) {
      return resolve(here, "..");
    }
    return resolve(here, "../..");
  } catch {
    return process.cwd();
  }
}

export function nativeLibraryPath(
  rootDir: string = repoRootDir(),
  platform: string = process.platform,
  arch: string = process.arch,
): string {
  return join(rootDir, "dist", "native", `${platform}-${arch}`, nativeLibraryFilename(platform));
}

interface BunFfiModule {
  dlopen: (
    path: string,
    symbols: Record<string, { args: string[]; returns: string }>,
  ) => {
    symbols: {
      muse_cosine_topk: (
        query: Float32Array,
        vectors: Float32Array,
        count: number,
        dims: number,
        k: number,
        outIdx: Uint32Array,
        outScore: Float32Array,
      ) => number;
      muse_sha256: (data: Uint8Array, len: number, out: Uint8Array) => void;
      muse_scan_secrets: (
        data: Uint8Array,
        len: number,
        outJson: Uint8Array,
        cap: number,
      ) => number;
    };
    close?: () => void;
  };
}

let cachedPath: string | undefined;
let cachedCore: NativeCore | null | undefined;

export function resetNativeCoreCache(): void {
  cachedPath = undefined;
  cachedCore = undefined;
}

function loadBunFfi(): BunFfiModule | null {
  if (typeof Bun === "undefined") return null;
  try {
    // Indirection keeps `bun build --target node` from rejecting `bun:ffi` at bundle time.
    const spec = "bun:ffi";
    const mod = require(spec) as BunFfiModule;
    return typeof mod?.dlopen === "function" ? mod : null;
  } catch {
    return null;
  }
}

/**
 * Attempt to load the optional Rust native core via `bun:ffi` `dlopen`.
 * Returns `null` cleanly when running outside Bun, when the compiled shared
 * library is absent, or when loading fails. Never throws.
 */
export function loadNativeCore(explicitPath?: string): NativeCore | null {
  const targetPath =
    explicitPath ?? process.env.MUSE_NATIVE_LIB_PATH ?? nativeLibraryPath();

  if (cachedCore !== undefined && cachedPath === targetPath) {
    return cachedCore;
  }

  cachedPath = targetPath;
  if (!existsSync(targetPath)) {
    cachedCore = null;
    return null;
  }

  const ffi = loadBunFfi();
  if (!ffi) {
    cachedCore = null;
    return null;
  }

  try {
    const lib = ffi.dlopen(targetPath, {
      muse_cosine_topk: {
        args: ["ptr", "ptr", "u32", "u32", "u32", "ptr", "ptr"],
        returns: "u32",
      },
      muse_sha256: {
        args: ["ptr", "usize", "ptr"],
        returns: "void",
      },
      muse_scan_secrets: {
        args: ["ptr", "usize", "ptr", "usize"],
        returns: "u32",
      },
    });

    const core: NativeCore = {
      libraryPath: targetPath,
      cosineTopK(
        query: Float32Array,
        vectors: Float32Array,
        count: number,
        dims: number,
        k: number,
      ): CosineTopKHit[] {
        const safeCount = Math.max(0, Math.floor(count));
        const safeDims = Math.max(0, Math.floor(dims));
        const safeK = Math.min(safeCount, Math.max(0, Math.floor(k)));
        if (safeCount === 0 || safeDims === 0 || safeK === 0) return [];
        if (query.length < safeDims || vectors.length < safeCount * safeDims) {
          throw new RangeError("Input vector buffers smaller than declared count * dims");
        }
        const outIdx = new Uint32Array(safeK);
        const outScore = new Float32Array(safeK);
        const written = lib.symbols.muse_cosine_topk(
          query,
          vectors,
          safeCount,
          safeDims,
          safeK,
          outIdx,
          outScore,
        );
        const n = Math.min(safeK, Number(written));
        const hits: CosineTopKHit[] = new Array(n);
        for (let i = 0; i < n; i++) {
          hits[i] = { index: outIdx[i]!, score: outScore[i]! };
        }
        return hits;
      },

      sha256(data: Uint8Array | string): Uint8Array {
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
        const out = new Uint8Array(32);
        lib.symbols.muse_sha256(bytes, bytes.byteLength, out);
        return out;
      },

      scanSecrets(text: string): string[] {
        const bytes = new TextEncoder().encode(text);
        let cap = 1024;
        let out = new Uint8Array(cap);
        let needed = Number(lib.symbols.muse_scan_secrets(bytes, bytes.byteLength, out, cap));
        if (needed >= cap) {
          cap = needed + 1;
          out = new Uint8Array(cap);
          needed = Number(lib.symbols.muse_scan_secrets(bytes, bytes.byteLength, out, cap));
        }
        const json = new TextDecoder().decode(out.subarray(0, Math.min(needed, cap - 1)));
        const parsed = JSON.parse(json);
        return Array.isArray(parsed) ? parsed.map(String) : [];
      },
    };

    cachedCore = core;
    return core;
  } catch {
    cachedCore = null;
    return null;
  }
}

/** Pure TypeScript cosine top-k implementation (always-available fallback). */
export function cosineTopKTs(
  query: Float32Array,
  vectors: Float32Array,
  count: number,
  dims: number,
  k: number,
): CosineTopKHit[] {
  const safeCount = Math.max(0, Math.floor(count));
  const safeDims = Math.max(0, Math.floor(dims));
  const safeK = Math.min(safeCount, Math.max(0, Math.floor(k)));
  if (safeCount === 0 || safeDims === 0 || safeK === 0) return [];
  if (query.length < safeDims || vectors.length < safeCount * safeDims) {
    throw new RangeError("Input vector buffers smaller than declared count * dims");
  }

  let qNormSq = 0;
  for (let i = 0; i < safeDims; i++) {
    const qv = query[i]!;
    qNormSq += qv * qv;
  }
  const qNorm = Math.sqrt(qNormSq);

  const scored: CosineTopKHit[] = new Array(safeCount);
  for (let idx = 0; idx < safeCount; idx++) {
    let score = 0;
    if (qNorm > 0) {
      const base = idx * safeDims;
      let dot = 0;
      let vNormSq = 0;
      for (let i = 0; i < safeDims; i++) {
        const qv = query[i]!;
        const vv = vectors[base + i]!;
        dot += qv * vv;
        vNormSq += vv * vv;
      }
      const vNorm = Math.sqrt(vNormSq);
      score = vNorm > 0 ? Math.fround(dot / (qNorm * vNorm)) : 0;
    }
    scored[idx] = { index: idx, score };
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.slice(0, safeK);
}

export function cosineTopK(
  query: Float32Array,
  vectors: Float32Array,
  count: number,
  dims: number,
  k: number,
  options: { useNative?: boolean; libraryPath?: string } = {},
): { hits: CosineTopKHit[]; backend: "native" | "ts" } {
  if (options.useNative) {
    const core = loadNativeCore(options.libraryPath);
    if (core) {
      return {
        hits: core.cosineTopK(query, vectors, count, dims, k),
        backend: "native",
      };
    }
  }
  return {
    hits: cosineTopKTs(query, vectors, count, dims, k),
    backend: "ts",
  };
}

export function sha256NativeOrTs(
  data: Uint8Array | string,
  options: { useNative?: boolean; libraryPath?: string } = {},
): { digest: Uint8Array; backend: "native" | "ts" } {
  if (options.useNative) {
    const core = loadNativeCore(options.libraryPath);
    if (core) {
      return { digest: core.sha256(data), backend: "native" };
    }
  }
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return {
    digest: new Uint8Array(createHash("sha256").update(bytes).digest()),
    backend: "ts",
  };
}

export function scanSecretsNativeOrTs(
  text: string,
  options: { useNative?: boolean; libraryPath?: string } = {},
): { matches: string[]; backend: "native" | "ts" } {
  if (options.useNative) {
    const core = loadNativeCore(options.libraryPath);
    if (core) {
      return { matches: core.scanSecrets(text), backend: "native" };
    }
  }
  return { matches: scanSecrets(text), backend: "ts" };
}
