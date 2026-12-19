import { describe, test, expect, afterEach } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { openStore, type Store } from "../src/store.ts";
import { getAuditTrail } from "../src/audit.ts";
import {
  contentHashFor,
  forgetOne,
  forgetOriginal,
  getOriginal,
  handleFor,
  listOriginals,
  missingHandleMessage,
  originalStats,
  originalsDir,
  originalsSettings,
  putOriginal,
  readOriginalText,
  sweepOriginals,
} from "../src/context/originals.ts";
import { produceShortenedView, SECRET_NO_COPY_NOTE } from "../src/context/producers.ts";
import { makeTempRoot } from "./helpers.ts";

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

function tempStore(): { root: string; memoryDir: string; store: Store } {
  const root = makeTempRoot();
  const memoryDir = join(root, ".memory");
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  return { root, memoryDir, store: openStore(memoryDir), };
}

function writeContextSettings(memoryDir: string, context: Record<string, unknown>): void {
  writeFileSync(
    join(memoryDir, "settings.json"),
    JSON.stringify({ version: 1, global: { context }, projects: {} }),
    "utf8",
  );
}

const SYNTHETIC_KEY = "ghp_123456789012345678901234567890123456";

describe("T-602: content-addressed originals store", () => {
  test("handle is the first 16 hex chars of SHA-256 and is stable for the same text", () => {
    const text = "the quick brown fox\nsecond line";
    const digest = createHash("sha256").update(text, "utf8").digest("hex");
    const handle = handleFor(text);
    expect(handle).toBe(digest.slice(0, 16));
    expect(handle).toMatch(/^[0-9a-f]{16}$/);
    expect(contentHashFor(text)).toBe(digest);
    expect(handleFor(text)).toBe(handle);
    expect(handleFor(`${text}!`)).not.toBe(handle);
  });

  test("put/get round-trip, idempotency, and full content_hash in the row", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const text = "original body\nline two";
    const first = putOriginal(store, { text, source: "memory_compress", project: "p1" });
    expect(first.stored).toBe(true);
    const handle = first.handle!;
    expect(handle).toBe(handleFor(text));
    expect(readOriginalText(store, handle)).toBe(text);
    expect(readOriginalText(store, "ffffffffffffffff")).toBeNull();

    const second = putOriginal(store, { text, source: "memory_compress", project: "p1" });
    expect(second.handle).toBe(handle);
    expect(listOriginals(store).length).toBe(1);
    const row = getOriginal(store, handle, { renew: false })!;
    expect(row.content_hash).toBe(contentHashFor(text));
    expect(row.bytes).toBe(Buffer.byteLength(text, "utf8"));
    expect(row.source).toBe("memory_compress");
    expect(row.project).toBe("p1");

    const puts = getAuditTrail(memoryDir, { operation: "context_original_put" });
    expect(puts.length).toBeGreaterThanOrEqual(2);
    expect(puts.every((event) => event.entry_id === handle)).toBe(true);
  });

  test("expiry is renewed on reuse and an expired original is absent", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const t0 = new Date("2026-01-01T00:00:00.000Z");
    const text = "renew me";
    const { handle } = putOriginal(store, { text, source: "test", now: t0 });
    const initial = getOriginal(store, handle!, { renew: false, now: t0 })!;
    expect(initial.expires_at).toBe("2026-01-08T00:00:00.000Z");

    const t1 = new Date("2026-01-03T00:00:00.000Z");
    const renewed = getOriginal(store, handle!, { now: t1 })!;
    expect(renewed.expires_at).toBe("2026-01-10T00:00:00.000Z");
    expect(renewed.renewed_at).toBe(t1.toISOString());

    // Still present on Jan 9 because reuse moved expiry to Jan 10.
    expect(getOriginal(store, handle!, { renew: false, now: new Date("2026-01-09T00:00:00.000Z") })).not.toBeNull();
    // Gone on Jan 10; an expired row is removed on access.
    expect(getOriginal(store, handle!, { renew: false, now: new Date("2026-01-10T00:00:00.000Z") })).toBeNull();
    expect(listOriginals(store).length).toBe(0);
  });

  test("settings read from settings.json control retention and cap defaults", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    expect(originalsSettings(store)).toEqual({ retentionDays: 7, maxMb: 500 });
    writeContextSettings(memoryDir, { originalsRetentionDays: 1, originalsMaxMb: 25 });
    expect(originalsSettings(store)).toEqual({ retentionDays: 1, maxMb: 25 });
    const now = new Date("2026-02-01T00:00:00.000Z");
    const { handle } = putOriginal(store, { text: "one day", source: "test", now });
    expect(getOriginal(store, handle!, { renew: false, now })!.expires_at).toBe(
      "2026-02-02T00:00:00.000Z",
    );
  });

  test("large originals spill to a 0600 file under .memory/originals and read back intact", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const text = `spilled-${"x".repeat(260 * 1024)}`;
    const { handle, stored } = putOriginal(store, { text, source: "test" });
    expect(stored).toBe(true);
    const row = getOriginal(store, handle!, { renew: false })!;
    expect(row.content).toBeNull();
    const filePath = join(originalsDir(store), `${handle}.txt`);
    expect(row.content_path).toBe(filePath);
    expect(existsSync(filePath)).toBe(true);
    expect(filePath.startsWith(memoryDir)).toBe(true);
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
    expect(statSync(originalsDir(store)).mode & 0o777).toBe(0o700);
    expect(readOriginalText(store, handle!)).toBe(text);
  });

  test("quota sweep evicts nearest-expiry old entries first and protects recent ones", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const realNow = new Date();
    const ago = (hours: number) => new Date(realNow.getTime() - hours * 60 * 60 * 1000);
    const make = (ch: string) => `${ch}${ch.repeat(599)}`;

    // Insert with a generous cap first so the hourly auto-sweep cannot evict
    // before the explicit sweep under test.
    writeContextSettings(memoryDir, { originalsMaxMb: 500 });
    const a = putOriginal(store, { text: make("A"), source: "test", now: ago(5) }).handle!;
    const b = putOriginal(store, { text: make("B"), source: "test", now: ago(4) }).handle!;
    const c = putOriginal(store, { text: make("C"), source: "test", now: realNow }).handle!;
    const d = putOriginal(store, { text: make("D"), source: "test", now: realNow }).handle!;
    expect(listOriginals(store).length).toBe(4);

    writeContextSettings(memoryDir, { originalsMaxMb: 0.0015 }); // ~1572 bytes
    const res = sweepOriginals(store, realNow);
    expect(res.evicted).toBe(2);
    const remaining = listOriginals(store).map((r) => r.handle);
    expect(remaining.sort()).toEqual([c, d].sort());
    expect(remaining).not.toContain(a);
    expect(remaining).not.toContain(b);
    expect(res.bytesAfter).toBeLessThanOrEqual(1573);
  });

  test("sweep removes expired entries before enforcing the cap", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const t0 = new Date("2026-03-01T00:00:00.000Z");
    const stale = putOriginal(store, { text: "stale", source: "test", now: t0 }).handle!;
    const fresh = putOriginal(store, { text: "fresh", source: "test", now: t0 }).handle!;
    const res = sweepOriginals(store, new Date("2026-03-09T00:00:00.000Z"));
    // Both were created at t0 with a 7-day retention, so both are expired.
    expect(res.expired).toBe(2);
    expect(listOriginals(store).length).toBe(0);
    expect([stale, fresh].every((h) => readOriginalText(store, h) === null)).toBe(true);
  });

  test("forget removes row, spilled file and reports whether it existed", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const text = `forget-${"y".repeat(270 * 1024)}`;
    const { handle } = putOriginal(store, { text, source: "test" });
    const filePath = join(originalsDir(store), `${handle}.txt`);
    expect(existsSync(filePath)).toBe(true);
    expect(forgetOriginal(store, handle!)).toBe(true);
    expect(existsSync(filePath)).toBe(false);
    expect(listOriginals(store).length).toBe(0);
    expect(forgetOne(store, handle!)).toBe(false);
    const forgets = getAuditTrail(memoryDir, { operation: "context_original_forget" });
    expect(forgets.length).toBe(1);
    expect(forgets[0]!.entry_id).toBe(handle!);
  });

  test("a copied store still resolves handles", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const text = "survives a copy";
    const { handle } = putOriginal(store, { text, source: "test", project: "p1" });
    (store.db as any)?.close?.();
    const copyRoot = makeTempRoot();
    cleanups.push(copyRoot);
    cpSync(memoryDir, join(copyRoot, ".memory"), { recursive: true });
    const copyStore = openStore(join(copyRoot, ".memory"));
    expect(readOriginalText(copyStore, handle!)).toBe(text);
  });

  test("stats and missing-handle explanation are honest about retention", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const { handle } = putOriginal(store, { text: "stats", source: "test" });
    const stats = originalStats(store);
    expect(stats.count).toBe(1);
    expect(stats.bytes).toBe(5);
    expect(stats.oldest).toBeTruthy();
    const msg = missingHandleMessage(store, "0123456789abcdef");
    expect(msg).toContain('nothing is stored under handle "0123456789abcdef"');
    expect(msg).toContain("7 days");
    expect(msg).toContain("Run the command again");
    expect(handle).toMatch(/^[0-9a-f]{16}$/);
  });

  test("rejects unsafe handles and writes nothing outside the store root", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    expect(putOriginal(store, { text: "../../etc/passwd", source: "test" }).stored).toBe(true);
    expect(getOriginal(store, "../../etc/passwd")).toBeNull();
    expect(readOriginalText(store, "../../etc/passwd")).toBeNull();
    expect(forgetOriginal(store, "../../etc/passwd")).toBe(false);
    const top = readdirSync(memoryDir).sort();
    expect(top).toContain("originals");
    const inside = readdirSync(join(memoryDir, "originals"));
    expect(inside.every((name) => name === ".last-sweep" || /^[0-9a-f]{16}\.txt$/.test(name))).toBe(true);
  });
});

describe("T-607: secret-aware storing for originals", () => {
  test("an original holding a secret is not stored and produces no handle", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const text = `deploy log\ntoken=${SYNTHETIC_KEY}\nend`;
    const res = putOriginal(store, { text, source: "memory_compress" });
    expect(res.stored).toBe(false);
    expect(res.handle).toBeNull();
    expect(res.reason).toBe("secret");
    expect(listOriginals(store).length).toBe(0);
    expect(existsSync(join(memoryDir, "originals", `${handleFor(text)}.txt`))).toBe(false);
    const puts = getAuditTrail(memoryDir, { operation: "context_original_put" });
    expect(puts.length).toBe(0);
  });

  test("produceShortenedView says 'no copy kept' instead of naming a handle", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const text = `line one\n${SYNTHETIC_KEY}\nline three`;
    const produced = produceShortenedView(store, {
      text,
      shown: text,
      source: "test",
      level: 3,
      kind: "focused",
      omitted: { lines: 1 },
    });
    expect(produced.stored).toBe(false);
    expect(produced.handle).toBeNull();
    expect(produced.note).toContain(SECRET_NO_COPY_NOTE);
    expect(produced.note).not.toContain("memory_more(handle=");
    expect(listOriginals(store).length).toBe(0);
    // The shortened view itself still carries the secret line verbatim.
    expect(text).toContain(SYNTHETIC_KEY);
  });

  test("a multi-line private key block is rejected whole", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const keyBlock = [
      "before",
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhg",
      "-----END RSA PRIVATE KEY-----",
      "after",
    ].join("\n");
    const res = putOriginal(store, { text: keyBlock, source: "test" });
    expect(res.stored).toBe(false);
    expect(res.reason).toBe("secret");
    expect(listOriginals(store).length).toBe(0);
  });

  test("a clean original is kept but a shown view that fails the scan is dropped", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const original = "clean original text\nsecond line";
    const res = putOriginal(store, {
      text: original,
      shown: `clean view then ${SYNTHETIC_KEY}`,
      source: "test",
      contractLevel: 1,
    });
    expect(res.stored).toBe(true);
    const row = getOriginal(store, res.handle!, { renew: false })!;
    expect(row.shown).toBeNull();
    expect(readOriginalText(store, res.handle!)).toBe(original);
  });

  test("a clean original with a clean view stores both", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const res = putOriginal(store, {
      text: "full text",
      shown: "full text",
      source: "test",
      contractLevel: 1,
    });
    const row = getOriginal(store, res.handle!, { renew: false })!;
    expect(row.shown).toBe("full text");
    expect(row.secret).toBe(0);
  });
});
