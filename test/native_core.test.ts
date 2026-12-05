import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  cosineTopK,
  cosineTopKTs,
  loadNativeCore,
  nativeLibraryPath,
  resetNativeCoreCache,
  scanSecretsNativeOrTs,
  sha256NativeOrTs,
} from "../src/native/index.ts";
import { buildNativeCore } from "../scripts/build-native.ts";
import { closeStore, openStore, propose } from "../src/store.ts";
import { setSettings } from "../src/settings/index.ts";
import { hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import { setVecLoaderMode } from "../src/vector/vec-index.ts";

function makeDeterministicRandomVectors(count: number, dims: number, seed = 42): Float32Array {
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
  const buf = new Float32Array(count * dims);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = next();
  }
  return buf;
}

describe("T-511: Hybrid Rust native core facade & TypeScript fallback", () => {
  let tmpDir: string;
  let memoryDir: string;
  let openedStores: Array<ReturnType<typeof openStore>> = [];

  const openTestStore = () => {
    const store = openStore(memoryDir);
    openedStores.push(store);
    return store;
  };

  beforeEach(() => {
    resetNativeCoreCache();
    tmpDir = mkdtempSync(join(tmpdir(), "muse-native-test-"));
    memoryDir = join(tmpDir, ".memory");
  });

  afterEach(async () => {
    // Windows locks open SQLite files, so close before removing the temp store.
    for (const store of openedStores.splice(0)) {
      try {
        await closeStore(store);
      } catch {}
    }
    setVecLoaderMode("auto");
    resetNativeCoreCache();
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("loadNativeCore returns null cleanly when library file is absent", () => {
    const missing = join(tmpDir, "missing-libmuse_core.so");
    expect(loadNativeCore(missing)).toBeNull();
    expect(nativeLibraryPath(tmpDir, "linux", "x64")).toContain(
      join("dist", "native", "linux-x64", "libmuse_core.so"),
    );
    expect(nativeLibraryPath(tmpDir, "darwin", "arm64")).toContain(
      join("dist", "native", "darwin-arm64", "libmuse_core.dylib"),
    );
    expect(nativeLibraryPath(tmpDir, "win32", "x64")).toContain(
      join("dist", "native", "win32-x64", "muse_core.dll"),
    );
  });

  test("cosineTopKTs handles normal ranking, ties, zero norms, and edge bounds", () => {
    const query = new Float32Array([1, 0, 0]);
    const vectors = new Float32Array([
      0, 1, 0, // 0
      0.6, 0.8, 0, // 0.6
      1, 0, 0, // 1.0
      0, 0, 0, // 0 (zero norm)
      -1, 0, 0, // -1.0
    ]);
    const top2 = cosineTopKTs(query, vectors, 5, 3, 2);
    expect(top2.map((h) => h.index)).toEqual([2, 1]);
    expect(Math.abs(top2[0]!.score - 1.0)).toBeLessThan(1e-6);
    expect(Math.abs(top2[1]!.score - 0.6)).toBeLessThan(1e-6);

    expect(cosineTopKTs(query, vectors, 5, 3, 0)).toEqual([]);
    expect(cosineTopKTs(query, vectors, 0, 3, 2)).toEqual([]);
    expect(() => cosineTopKTs(query, new Float32Array(2), 2, 3, 1)).toThrow(RangeError);
  });

  test("wrappers fall back cleanly to pure TS when native library is absent", () => {
    const missing = join(tmpDir, "absent.so");
    const query = makeDeterministicRandomVectors(1, 16, 7);
    const vectors = makeDeterministicRandomVectors(20, 16, 11);

    const cos = cosineTopK(query, vectors, 20, 16, 5, { useNative: true, libraryPath: missing });
    expect(cos.backend).toBe("ts");
    expect(cos.hits).toHaveLength(5);

    const sha = sha256NativeOrTs("abc", { useNative: true, libraryPath: missing });
    expect(sha.backend).toBe("ts");
    expect(Buffer.from(sha.digest).toString("hex")).toBe(
      createHash("sha256").update("abc").digest("hex"),
    );

    const syntheticSecret = ["sk", "proj", "abcdefghijklmnopqrstuvwx"].join("-");
    const scan = scanSecretsNativeOrTs(syntheticSecret, { useNative: true, libraryPath: missing });
    expect(scan.backend).toBe("ts");
    expect(scan.matches.length).toBeGreaterThan(0);
  });

  test("hybridSearch respects retrieval.nativeAcceleration=true via fallback when native is absent", () => {
    const store = openTestStore();
    propose(store, {
      title: "Redis cache eviction",
      content: "Configure maxmemory-policy allkeys-lru on Redis cache nodes.",
      project: "core",
      confirmed: true,
    });
    propose(store, {
      title: "Postgres vacuum tuning",
      content: "Tune autovacuum scale factor for high-churn tables.",
      project: "core",
      confirmed: true,
    });
    saveIndex(rebuildIndex(store), memoryDir);
    setVecLoaderMode("disabled");

    const baseline = hybridSearch(store, memoryDir, "Redis cache eviction", { limit: 5 });
    expect(baseline).not.toBeNull();
    expect(baseline!.length).toBeGreaterThan(0);

    setSettings(memoryDir, {
      retrieval: {
        defaultMode: "hybrid",
        defaultTokenBudget: 2000,
        defaultDisclosureDepth: "L2",
        treeMaxDepth: 5,
        enableLLMReasoning: false,
        hybridVectorWeight: 0.5,
        hybridTreeWeight: 0.5,
        nativeAcceleration: true,
      },
    });

    const accelerated = hybridSearch(store, memoryDir, "Redis cache eviction", { limit: 5 });
    expect(accelerated).not.toBeNull();
    expect(accelerated!.map((r) => r.entry.id)).toEqual(baseline!.map((r) => r.entry.id));
    for (let i = 0; i < accelerated!.length; i++) {
      expect(Math.abs(accelerated![i]!.cosine - baseline![i]!.cosine)).toBeLessThan(1e-5);
      expect(Math.abs(accelerated![i]!.score - baseline![i]!.score)).toBeLessThan(1e-5);
    }
  });

  test("buildNativeCore reports actionable error when cargo toolchain is missing", () => {
    const res = buildNativeCore({ cargoBin: "nonexistent-cargo-toolchain-xyz" });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("cargo build --release");
    expect(res.error).toContain("https://rustup.rs/");
  });

  test("native vs TS parity (runs when compiled library is present or MUSE_REQUIRE_NATIVE_PARITY=1)", () => {
    const core = loadNativeCore();
    if (!core) {
      if (process.env.MUSE_REQUIRE_NATIVE_PARITY === "1") {
        throw new Error(
          `MUSE_REQUIRE_NATIVE_PARITY=1 set, but native core not found at ${nativeLibraryPath()}`,
        );
      }
      return;
    }

    // 1. Cosine top-k parity on random 256-dim vectors
    const count = 500;
    const dims = 256;
    const k = 25;
    const query = makeDeterministicRandomVectors(1, dims, 101);
    const vectors = makeDeterministicRandomVectors(count, dims, 202);

    const tsHits = cosineTopKTs(query, vectors, count, dims, k);
    const nativeRes = cosineTopK(query, vectors, count, dims, k, { useNative: true });
    expect(nativeRes.backend).toBe("native");
    expect(nativeRes.hits.map((h) => h.index)).toEqual(tsHits.map((h) => h.index));
    for (let i = 0; i < k; i++) {
      expect(Math.abs(nativeRes.hits[i]!.score - tsHits[i]!.score)).toBeLessThan(1e-6);
    }

    // 2. SHA-256 parity
    const payload = "musememory-native-sha256-parity-vector-2026";
    const nativeSha = sha256NativeOrTs(payload, { useNative: true });
    expect(nativeSha.backend).toBe("native");
    expect(Buffer.from(nativeSha.digest).toString("hex")).toBe(
      createHash("sha256").update(payload).digest("hex"),
    );

    // 3. Secret scan parity
    const syntheticSecret = ["sk", "proj", "abcdefghijklmnopqrstuvwx"].join("-");
    const nativeScan = scanSecretsNativeOrTs(syntheticSecret, { useNative: true });
    const tsScan = scanSecretsNativeOrTs(syntheticSecret, { useNative: false });
    expect(nativeScan.backend).toBe("native");
    expect(nativeScan.matches).toEqual(tsScan.matches);

    // 4. 10k x 256 benchmark recorded (not wall-clock asserted)
    const benchCount = 10_000;
    const benchVecs = makeDeterministicRandomVectors(benchCount, dims, 303);
    const t0 = performance.now();
    cosineTopKTs(query, benchVecs, benchCount, dims, 10);
    const tsMs = performance.now() - t0;

    const t1 = performance.now();
    cosineTopK(query, benchVecs, benchCount, dims, 10, { useNative: true });
    const nativeMs = performance.now() - t1;
    console.log(
      `[bench 10kx256 top-10] ts=${tsMs.toFixed(2)}ms native=${nativeMs.toFixed(2)}ms speedup=${(tsMs / Math.max(0.001, nativeMs)).toFixed(2)}x`,
    );
  });
});
