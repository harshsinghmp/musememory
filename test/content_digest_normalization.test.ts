import { describe, test, expect } from "bun:test";
import { computeContentDigest, normalizeContentForDigest } from "../src/util/digest.ts";
import { normalizeContent, computeContentHash } from "../src/quality/dedup.ts";
import { computeFactDigest } from "../src/compaction/dedup.ts";

/** sha256("hello world") — the target of the normalisation below. */
const HELLO_WORLD_SHA256 = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";

describe("shared content digest", () => {
  test("normalisation is exactly lowercase + collapse-whitespace + trim", () => {
    expect(normalizeContentForDigest("  Hello\n\n\tWORLD  ")).toBe("hello world");
    expect(normalizeContentForDigest("")).toBe("");
    expect(computeContentDigest("  Hello\n\n\tWORLD  ")).toBe(HELLO_WORLD_SHA256);
  });

  test("CRLF, LF and lone CR normalise to the same digest", () => {
    const lf = "line one\nline two\n";
    const crlf = "line one\r\nline two\r\n";
    const cr = "line one\rline two\r";
    expect(computeContentDigest(crlf)).toBe(computeContentDigest(lf));
    expect(computeContentDigest(cr)).toBe(computeContentDigest(lf));
    expect(normalizeContentForDigest(crlf)).toBe("line one line two");
  });

  test("trailing whitespace and reindentation do not change the digest", () => {
    expect(computeContentDigest("alpha\n  beta\n\n")).toBe(computeContentDigest("alpha beta"));
    expect(computeContentDigest("alpha\t\tbeta   ")).toBe(computeContentDigest("alpha beta"));
  });

  test("case folding is part of the contract", () => {
    expect(computeContentDigest("Alpha Beta")).toBe(computeContentDigest("alpha beta"));
    expect(normalizeContentForDigest("ALPHA")).toBe("alpha");
  });

  test("Unicode is NOT normalised: NFC and NFD stay distinct, each deterministically", () => {
    // The old code never called String.prototype.normalize, so composed and
    // decomposed accents hash differently. Preserved on purpose — adding
    // .normalize("NFC") here would orphan every digest already stored.
    const nfc = "caf\u00e9";
    const nfd = "cafe\u0301";
    expect(nfc).not.toBe(nfd);
    expect(computeContentDigest(nfc)).not.toBe(computeContentDigest(nfd));
    expect(computeContentDigest(nfd)).toBe(computeContentDigest(nfd));
    expect(computeContentDigest(nfc)).toBe(computeContentDigest(nfc));
  });

  test("punctuation and markdown are preserved — normalizeText is not folded in", () => {
    // quality/dedup.ts normalizeText() is deliberately stricter (strips markdown
    // and punctuation); it must stay a separate function.
    expect(computeContentDigest("a-b")).not.toBe(computeContentDigest("a b"));
    expect(computeContentDigest("# heading")).not.toBe(computeContentDigest("heading"));
    expect(computeContentDigest("# heading")).toBe(
      computeFactDigest("# heading"),
    );
  });

  test("both legacy entry points return the shared digest", () => {
    for (const input of ["Hello World", "a\r\nb", "  x  ", "caf\u00e9", ""]) {
      expect(computeContentHash(input)).toBe(computeContentDigest(input));
      expect(computeFactDigest(input)).toBe(computeContentDigest(input));
      expect(normalizeContent(input)).toBe(normalizeContentForDigest(input));
    }
  });

  test("nullish input keeps each caller's historical tolerance", () => {
    // quality/dedup.ts guarded with `(content || "")`; compaction's never did.
    expect(computeContentHash(undefined as unknown as string)).toBe(computeContentDigest(""));
    expect(computeContentHash(null as unknown as string)).toBe(computeContentDigest(""));
    expect(normalizeContent(undefined as unknown as string)).toBe("");
    expect(() => computeFactDigest(undefined as unknown as string)).toThrow();
    expect(() => computeFactDigest(null as unknown as string)).toThrow();
  });
});
