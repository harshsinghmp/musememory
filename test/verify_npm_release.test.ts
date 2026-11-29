import { describe, expect, it } from "bun:test";
import { registryVersionUrl, validateVersionPayload } from "../scripts/verify-npm-release.ts";

describe("npm release verification", () => {
  it("builds the per-version registry URL", () => {
    expect(registryVersionUrl("musememory", "3.5.7")).toBe(
      "https://registry.npmjs.org/musememory/3.5.7",
    );
    expect(registryVersionUrl("@scope/name", "1.0.0")).toBe(
      "https://registry.npmjs.org/%40scope%2Fname/1.0.0",
    );
  });

  it("accepts a payload whose version and tarball match", () => {
    const verdict = validateVersionPayload(
      { version: "3.5.7", dist: { tarball: "https://registry.npmjs.org/musememory/-/musememory-3.5.7.tgz" } },
      "3.5.7",
    );
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.tarball).toContain("musememory-3.5.7.tgz");
  });

  it("rejects a different version instead of trusting a 200", () => {
    const verdict = validateVersionPayload(
      { version: "3.5.6", dist: { tarball: "https://example.test/x.tgz" } },
      "3.5.7",
    );
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("3.5.6");
  });

  it("rejects a payload without an absolute tarball URL", () => {
    expect(validateVersionPayload({ version: "3.5.7", dist: {} }, "3.5.7").ok).toBe(false);
    expect(
      validateVersionPayload({ version: "3.5.7", dist: { tarball: "/relative.tgz" } }, "3.5.7").ok,
    ).toBe(false);
  });
});
