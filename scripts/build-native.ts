/**
 * Build script for the optional `crates/muse-core` Rust FFI library (T-511).
 *
 * Checks for `cargo`, runs `cargo build --release --manifest-path crates/muse-core/Cargo.toml`,
 * and copies the resulting shared library to `dist/native/<platform>-<arch>/`.
 *
 * When `cargo` is unavailable locally, exits non-zero with an actionable
 * message instead of faking a native build.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLibraryFilename, nativeLibraryPath } from "../src/native/index.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const MANIFEST = join(ROOT, "crates", "muse-core", "Cargo.toml");

export interface BuildNativeResult {
  ok: boolean;
  outputPath?: string;
  error?: string;
}

export function buildNativeCore(options: { cargoBin?: string; rootDir?: string } = {}): BuildNativeResult {
  const cargoBin = options.cargoBin ?? "cargo";
  const rootDir = options.rootDir ?? ROOT;
  const manifestPath = join(rootDir, "crates", "muse-core", "Cargo.toml");

  const probe = spawnSync(cargoBin, ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    return {
      ok: false,
      error:
        `Missing Rust toolchain: '${cargoBin} --version' failed. ` +
        `Cannot run 'cargo build --release --manifest-path crates/muse-core/Cargo.toml'. ` +
        `Install Rust from https://rustup.rs/ (pure TypeScript fallback remains active).`,
    };
  }

  const build = spawnSync(
    cargoBin,
    ["build", "--release", "--manifest-path", manifestPath],
    { cwd: rootDir, encoding: "utf8", stdio: "inherit" },
  );
  if (build.error || build.status !== 0) {
    return {
      ok: false,
      error: `cargo build --release failed with status ${build.status ?? -1}`,
    };
  }

  const libName = nativeLibraryFilename(process.platform);
  const builtPath = join(rootDir, "crates", "muse-core", "target", "release", libName);
  if (!existsSync(builtPath)) {
    return {
      ok: false,
      error: `Expected native artifact not found at ${builtPath}`,
    };
  }

  const destPath = nativeLibraryPath(rootDir, process.platform, process.arch);
  mkdirSync(dirname(destPath), { recursive: true });
  copyFileSync(builtPath, destPath);
  return { ok: true, outputPath: destPath };
}

if (import.meta.main) {
  const res = buildNativeCore();
  if (!res.ok) {
    console.error(`Error: ${res.error}`);
    process.exit(1);
  }
  console.log(`Built native core: ${res.outputPath}`);
}
