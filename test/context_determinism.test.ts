import { describe, test, expect } from "bun:test";
import { compressPromptContext } from "../src/compress.ts";
import { handleFor } from "../src/context/originals.ts";

/** Deterministic xorshift PRNG so the fuzz corpus is the same on every run. */
function prng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0xffffffff;
  };
}

const ALPHABETS = [
  "abcXYZ 0123\n\t\r",
  "éλ中文🙂🧠 \n",
  '"{}[]:,.\\/-_+=',
  "abcdefghijklmnopqrstuvwxyz",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
];

const STRUCTURED_INPUTS: string[] = [
  "",
  " ",
  "\n\n\n\n",
  "\t  \n",
  "a\na\na",
  "aa\naa\naa",
  "### Relevant Memories & Learned Patterns\n\n\n\nfact",
  "*Memory Directive: When learning durable facts, call memory_capture immediately.*",
  "const obj = " + JSON.stringify({ a: [1, 2, { b: "x".repeat(50) }], nested: { c: true } }, null, 2),
  "id,name,value\n1,alpha,10\n2,beta,20\n3,gamma,30",
  Array.from({ length: 60 }, (_, i) => `2026-01-01T00:00:${String(i).padStart(2, "0")}Z INFO worker ${i % 5} done`).join("\n"),
  "[".repeat(2000) + "]".repeat(2000),
  '{"deep":' + "[".repeat(500) + "1" + "]".repeat(500) + "}",
  "---\n\n---\n\nheader\n### User Profile & Preferences (USER.md)\n\n",
  "\r\nline one\r\n\r\n\r\nline two\r\n",
];

function fuzzCorpus(): string[] {
  const inputs = [...STRUCTURED_INPUTS];
  const rand = prng(20261219);
  for (let i = 0; i < 10_000; i++) {
    const alpha = ALPHABETS[Math.floor(rand() * ALPHABETS.length)]!;
    const len = Math.floor(rand() * 240);
    let s = "";
    for (let j = 0; j < len; j++) {
      s += alpha[Math.floor(rand() * alpha.length)]!;
    }
    // Occasionally embed a repeated line block to exercise folding.
    if (i % 7 === 0) {
      const line = `repeat-${i}`.repeat(1 + (i % 4));
      s += "\n" + Array.from({ length: 3 + (i % 5) }, () => line).join("\n") + "\n";
    }
    inputs.push(s);
  }
  return inputs;
}

describe("T-606: determinism and size invariants", () => {
  test("every fuzz input is never longer, never empty, and identical on rerun", () => {
    const corpus = fuzzCorpus();
    expect(corpus.length).toBeGreaterThanOrEqual(10_000);
    for (const level of ["light", "aggressive"] as const) {
      for (const input of corpus) {
        const a = compressPromptContext(input, { level });
        const b = compressPromptContext(input, { level });
        expect(a.compressed).toBe(b.compressed);
        expect(a.note).toBe(b.note);
        expect(a.contract).toEqual(b.contract);
        expect(a.compressed.length).toBeLessThanOrEqual(input.length);
        if (input.length > 0) {
          expect(a.compressed.length).toBeGreaterThan(0);
        }
        if (input.length === 0) {
          expect(a.compressed).toBe("");
        }
      }
    }
  });

  test("no clock, random id or counter leaks into a view", () => {
    const originalNow = Date.now;
    const originalRandom = Math.random;
    try {
      const input = "### Active Working Constraints (CURRENT.md)\n\n\n\n- one constraint\n";
      Date.now = () => 1_000_000_000_000;
      Math.random = () => 0.111;
      const first = compressPromptContext(input, { level: "aggressive" });
      Date.now = () => 2_000_000_000_000;
      Math.random = () => 0.999;
      const second = compressPromptContext(input, { level: "aggressive" });
      expect(second).toEqual(first);
      expect(first.compressed).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      expect(first.compressed).not.toMatch(/\b20\d{2}\b/);
      expect(first.note).not.toMatch(/\b20\d{2}\b/);
    } finally {
      Date.now = originalNow;
      Math.random = originalRandom;
    }
  });

  test("short repeated runs that would grow are left unchanged", () => {
    const input = "a\na\na";
    const aggressive = compressPromptContext(input, { level: "aggressive" });
    expect(aggressive.compressed).toBe(input);
    expect(aggressive.compressed.length).toBeLessThanOrEqual(input.length);
    expect(aggressive.contract.omitted).toEqual({});
  });

  test("failure-path identity: directive-only text returns unchanged, not empty", () => {
    const input = "*Memory Directive: When learning durable facts, call memory_capture immediately.*";
    const result = compressPromptContext(input, { level: "light" });
    expect(result.compressed).toBe(input);
    expect(result.contract.declaredFormatting).toEqual([]);
  });

  test("deep nesting does not throw or stack overflow", () => {
    const deep = `${"[".repeat(50_000)}leaf${"]".repeat(50_000)}`;
    const a = compressPromptContext(deep, { level: "aggressive" });
    const b = compressPromptContext(deep, { level: "aggressive" });
    expect(a.compressed).toBe(b.compressed);
    expect(a.compressed.length).toBeLessThanOrEqual(deep.length);
    expect(a.compressed.length).toBeGreaterThan(0);
  });

  test("handles are content hashes, so repeated output gets the same handle", () => {
    const output = "same output bytes";
    expect(handleFor(output)).toBe(handleFor(output));
    expect(handleFor(output)).toBe(handleFor(`${output}`));
    expect(handleFor(output)).not.toBe(handleFor(`${output}\n`));
  });
});
