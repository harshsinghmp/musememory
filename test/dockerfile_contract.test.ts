import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

describe("Dockerfile and docker-compose contract (T-514)", () => {
  const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
  const composeRaw = readFileSync(join(ROOT, "docker-compose.yml"), "utf8");
  const compose = yaml.load(composeRaw) as {
    services?: {
      musememory?: {
        environment?: Record<string, string> | string[];
        volumes?: string[];
        stdin_open?: boolean;
        tty?: boolean;
        command?: string[];
        user?: string;
      };
    };
  };

  it("Dockerfile uses a multi-stage builder/runtime layout without running tests or tsc", () => {
    expect(dockerfile).toMatch(/FROM\s+\S+\s+AS\s+builder/i);
    expect(dockerfile).toMatch(/FROM\s+\S+\s+AS\s+runtime/i);
    expect(dockerfile).not.toMatch(/RUN\s+.*bun\s+test/i);
    expect(dockerfile).not.toMatch(/RUN\s+.*tsc\s+--noEmit/i);
  });

  it("Dockerfile installs production dependencies only and copies runtime assets", () => {
    expect(dockerfile).toContain("--production");
    for (const asset of [
      "dist",
      "skills",
      "docs/agent-reference.md",
      "docs/cli-reference.md",
      "schema.json",
      "claims.json",
      "README.md",
      "package.json",
    ]) {
      expect(dockerfile).toContain(asset);
    }
  });

  it("Dockerfile runs as non-root user muse (UID 10001) with pinned MEMORY_DIR and MCP entrypoint", () => {
    expect(dockerfile).toMatch(/adduser\s+[^\n]*-u\s+10001[^\n]*\bmuse\b/);
    expect(dockerfile).toMatch(/^\s*USER\s+muse\b/m);
    expect(dockerfile).toContain("MEMORY_DIR=/data/.memory");
    expect(dockerfile).toContain('VOLUME ["/data/.memory"]');
    expect(dockerfile).toContain('ENTRYPOINT ["bun", "/app/dist/index.js"]');
    expect(dockerfile).toContain('CMD ["mcp"]');
  });

  it("docker-compose.yml mounts ./.memory:/data/.memory and sets MEMORY_DIR=/data/.memory (no MUSE_HOME)", () => {
    const svc = compose.services?.musememory;
    expect(svc).toBeDefined();
    expect(svc?.volumes).toContain("./.memory:/data/.memory");
    expect(composeRaw).not.toContain(".musememory");
    expect(composeRaw).not.toContain("MUSE_HOME");

    const env = svc?.environment;
    if (Array.isArray(env)) {
      expect(env).toContain("MEMORY_DIR=/data/.memory");
    } else {
      expect(env?.MEMORY_DIR).toBe("/data/.memory");
    }

    expect(svc?.stdin_open).toBe(true);
    expect(svc?.tty).toBe(true);
    expect(svc?.command).toEqual(["mcp"]);
  });

  it("maps the host UID/GID by default so a private 0700 bind mount stays writable", () => {
    const svc = compose.services?.musememory;
    expect(svc?.user).toContain("MUSE_UID");
    expect(svc?.user).toContain("MUSE_GID");
    expect(svc?.user).not.toBe("0:0");

    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain('--user "$(id -u):$(id -g)"');
  });
});
