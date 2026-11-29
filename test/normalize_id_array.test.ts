import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { normalizeIdArray } from "../src/util/ids.ts";

const SRC = join(import.meta.dir, "..", "src");

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

describe("normalizeIdArray — shared link-field coercion", () => {
  test("undefined, null and the empty string coerce to an empty array", () => {
    expect(normalizeIdArray(undefined)).toEqual([]);
    expect(normalizeIdArray(null)).toEqual([]);
    expect(normalizeIdArray("")).toEqual([]);
  });

  test("non-array input is wrapped — the string | string[] rule the old callers had", () => {
    // store.ts, schema.ts (as normalizeIdList) and trace.ts all did exactly this.
    expect(normalizeIdArray("m_1")).toEqual(["m_1"]);
    expect(normalizeIdArray("m_1")).toHaveLength(1);
    // No comma splitting and no trimming: a whitespace-only scalar is a valid-looking id.
    expect(normalizeIdArray(" ")).toEqual([" "]);
    expect(normalizeIdArray("a,b")).toEqual(["a,b"]);
  });

  test("arrays pass through unchanged: order preserved, duplicates and empty entries kept", () => {
    // The historical body was a pure coercion (`return val`), not a sanitiser:
    // it never deduped, trimmed or filtered. Deduping here would change what the
    // store persists for existing entries, so the test pins the weaker contract.
    const input = ["m_b", "m_a", "m_b", "", "  "];
    const out = normalizeIdArray(input);
    expect(out).toEqual(["m_b", "m_a", "m_b", "", "  "]);
    expect(out).toHaveLength(5);
  });

  test("an array is returned by reference, not copied", () => {
    // Callers relied on `return val`; a defensive copy would be a silent change.
    const input = ["m_1", "m_2"];
    expect(normalizeIdArray(input)).toBe(input);
  });

  test("there is exactly one implementation left under src/", () => {
    const declarations: string[] = [];
    const aliases: string[] = [];
    for (const file of tsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      if (/function\s+normalizeIdArray\s*\(/.test(text)) declarations.push(file);
      if (/normalizeIdList/.test(text)) aliases.push(file);
    }
    expect(declarations).toEqual([join(SRC, "util", "ids.ts")]);
    expect(aliases).toEqual([]);
  });
});
