/**
 * Verifies that the npm registry actually serves the version this repository
 * just published.
 *
 * Why this exists
 * ---------------
 * `npm publish` exits 0 and prints `+ package@version` while the registry is
 * still "processing" the tarball. The last several releases showed the same
 * pattern: the publish job was green, but `registry.npmjs.org/<pkg>/<version>`
 * returned 404 for minutes. "The publish command succeeded" is not evidence a
 * user can install the package.
 *
 * This script polls the exact version document, then downloads the tarball and
 * checks it is non-empty. It is deliberately separate from `npm publish` so a
 * timeout is a distinct, named failure rather than a silent green job.
 *
 * Usage:
 *   bun run scripts/verify-npm-release.ts
 *   bun run scripts/verify-npm-release.ts --version 3.5.7 --timeout 600
 */
import { readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const REGISTRY = "https://registry.npmjs.org";

export function registryVersionUrl(pkg: string, version: string): string {
  // A scoped package's slash must be encoded for the per-version endpoint.
  return `${REGISTRY}/${encodeURIComponent(pkg)}/${encodeURIComponent(version)}`;
}

export interface RegistryVersionPayload {
  version?: unknown;
  dist?: { tarball?: unknown };
}

export function validateVersionPayload(
  payload: RegistryVersionPayload,
  version: string,
): { ok: true; tarball: string } | { ok: false; reason: string } {
  if (payload.version !== version) {
    return { ok: false, reason: `registry reports version ${JSON.stringify(payload.version)}, expected ${version}` };
  }
  const tarball = payload.dist?.tarball;
  if (typeof tarball !== "string" || !/^https?:\/\//.test(tarball)) {
    return { ok: false, reason: "registry payload has no absolute dist.tarball" };
  }
  return { ok: true, tarball };
}

interface Args {
  pkg: string;
  version: string;
  timeoutMs: number;
  intervalMs: number;
}

function parseArgs(argv: string[]): Args {
  const args = argv.filter((a) => a !== "--");
  const read = (flag: string): string | undefined => {
    const eq = args.find((a) => a.startsWith(`--${flag}=`));
    if (eq) return eq.slice(flag.length + 3);
    const idx = args.indexOf(`--${flag}`);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const pkg = read("package") ?? "musememory";
  const version = read("version") ?? (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;
  const timeout = Number.parseInt(read("timeout") ?? "600", 10);
  const interval = Number.parseInt(read("interval") ?? "10", 10);
  return {
    pkg,
    version,
    timeoutMs: (Number.isFinite(timeout) && timeout > 0 ? timeout : 600) * 1000,
    intervalMs: (Number.isFinite(interval) && interval > 0 ? interval : 10) * 1000,
  };
}

async function main(): Promise<number> {
  const { pkg, version, timeoutMs, intervalMs } = parseArgs(process.argv.slice(2));
  const url = registryVersionUrl(pkg, version);
  const started = Date.now();
  let last = "no response";

  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url, { headers: { accept: "application/json" } });
      if (response.status === 200) {
        const payload = (await response.json()) as RegistryVersionPayload;
        const verdict = validateVersionPayload(payload, version);
        if (!verdict.ok) {
          last = verdict.reason;
        } else {
          const tarball = await fetch(verdict.tarball);
          if (!tarball.ok) {
            last = `tarball responded ${tarball.status}`;
          } else {
            const bytes = (await tarball.arrayBuffer()).byteLength;
            if (bytes <= 0) {
              last = "tarball is empty";
            } else {
              console.log(`registry serves ${pkg}@${version} (${bytes.toLocaleString()} byte tarball) — verified`);
              return 0;
            }
          }
        }
      } else {
        last = `version endpoint responded ${response.status}`;
      }
    } catch (err: unknown) {
      last = err instanceof Error ? err.message : String(err);
    }
    await Bun.sleep(intervalMs);
  }

  console.error(
    `FAIL: ${pkg}@${version} was not resolvable from the registry within ${Math.round(timeoutMs / 1000)}s (last: ${last})`,
  );
  return 1;
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.stack || err.message : String(err));
      process.exit(1);
    });
}
