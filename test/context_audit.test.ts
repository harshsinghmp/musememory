import { describe, test, expect, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { openStore, type Store } from "../src/store.ts";
import { compressPromptContext } from "../src/compress.ts";
import { produceShortenedView } from "../src/context/producers.ts";
import { putOriginal } from "../src/context/originals.ts";
import {
  auditCompressionContracts,
  formatCompressionAuditReport,
  verifyStoredOriginal,
} from "../src/context/verify.ts";
import { evaluateProjectHealth } from "../src/health/index.ts";
import { makeTempRoot } from "./helpers.ts";

const BIN = join(import.meta.dir, "..", "bin", "memory.ts");

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

function tempStore(): { root: string; memoryDir: string; store: Store } {
  const root = makeTempRoot();
  const memoryDir = join(root, ".memory");
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  return { root, memoryDir, store: openStore(memoryDir) };
}

function storeLevel1(store: Store, text: string): string {
  const compressed = compressPromptContext(text, { level: "light" });
  const produced = produceShortenedView(store, {
    text,
    shown: compressed.compressed,
    source: "memory_compress",
    level: compressed.contract.level,
    kind: "formatting only",
    kept: `kept ${compressed.compressedTokens} of ${compressed.originalTokens} tokens`,
    declaredFormatting: compressed.contract.declaredFormatting,
  });
  return produced.handle!;
}

function storeLevel2(store: Store, text: string): string {
  const compressed = compressPromptContext(text, { level: "aggressive" });
  const produced = produceShortenedView(store, {
    text,
    shown: compressed.compressed,
    source: "memory_compress",
    level: compressed.contract.level,
    kind: "repeats only",
    kept: `kept ${compressed.compressedTokens} of ${compressed.originalTokens} tokens`,
    omitted: compressed.contract.omitted,
    declaredFormatting: compressed.contract.declaredFormatting,
  });
  return produced.handle!;
}

function storeLevel3(store: Store, text: string): string {
  const firstLines = text.split("\n").slice(0, 2).join("\n");
  const produced = produceShortenedView(store, {
    text,
    shown: firstLines,
    source: "test_level3",
    level: 3,
    kind: "focused",
    kept: "kept two of many lines",
    omitted: { lines: 8 },
  });
  return produced.handle!;
}

const LEVEL1_TEXT = "### Active Working Constraints (CURRENT.md)\n\n\n\nKeep this architectural fact.\n";
const LEVEL2_TEXT = "start\nsame line\nsame line\nsame line\nsame line\nend";
const LEVEL3_TEXT = Array.from({ length: 10 }, (_, i) => `line ${i + 1}: exact detail ${i + 1}`).join("\n");

describe("T-605: compression contract audit", () => {
  test("level 1 passes when the view decodes through the declared formatting", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel1(store, LEVEL1_TEXT);
    const report = auditCompressionContracts(store);
    expect(report.items).toHaveLength(1);
    expect(report.items[0]).toEqual({ handle, level: 1, verdict: "PASS" });
    expect(report.pass).toBe(1);
    expect(report.fail).toBe(0);
  });

  test("a tampered level-1 view fails with a decoding reason", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel1(store, LEVEL1_TEXT);
    const row = store.db!.query<{ shown: string }>("SELECT shown FROM context_originals WHERE handle = ?").get([handle])!;
    store.db!.run("UPDATE context_originals SET shown = ? WHERE handle = ?", [
      `${row.shown} tampered`,
      handle,
    ]);
    const report = auditCompressionContracts(store);
    expect(report.items).toHaveLength(1);
    expect(report.items[0]!.verdict).toBe("FAIL");
    expect(report.items[0]!.reason).toBe("view did not decode to original bytes");
    expect(report.fail).toBe(1);
    const rendered = formatCompressionAuditReport(report);
    expect(rendered).toContain(`${handle}  level 1  FAIL  view did not decode to original bytes`);
    expect(rendered).toContain("summary: 0 pass, 1 fail, 0 unverifiable");
  });

  test("level 2 passes when folded runs expand to exact source lines and counts", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel2(store, LEVEL2_TEXT);
    expect(store.db!.query<{ shown: string }>("SELECT shown FROM context_originals WHERE handle = ?").get([handle])!.shown).toContain("same line  [×4]");
    const report = auditCompressionContracts(store);
    expect(report.items[0]).toEqual({ handle, level: 2, verdict: "PASS" });
  });

  test("level 2 fails with 'kind or count mismatch' when a folded count is changed", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel2(store, LEVEL2_TEXT);
    const row = store.db!.query<{ shown: string }>("SELECT shown FROM context_originals WHERE handle = ?").get([handle])!;
    store.db!.run("UPDATE context_originals SET shown = ? WHERE handle = ?", [
      row.shown.replace("[×4]", "[×3]"),
      handle,
    ]);
    const report = auditCompressionContracts(store);
    expect(report.items[0]!.verdict).toBe("FAIL");
    expect(report.items[0]!.reason).toBe("kind or count mismatch");
  });

  test("level 2 fails when a distinct kind is folded or altered", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel2(store, LEVEL2_TEXT);
    const row = store.db!.query<{ shown: string }>("SELECT shown FROM context_originals WHERE handle = ?").get([handle])!;
    store.db!.run("UPDATE context_originals SET shown = ? WHERE handle = ?", [
      row.shown.replace("same line  [×4]", "different line  [×4]"),
      handle,
    ]);
    const report = auditCompressionContracts(store);
    expect(report.items[0]!.verdict).toBe("FAIL");
    expect(report.items[0]!.reason).toBe("kind or count mismatch");
  });

  test("level 3 passes when the note and contract resolve to the same handle", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel3(store, LEVEL3_TEXT);
    const report = auditCompressionContracts(store);
    expect(report.items[0]).toEqual({ handle, level: 3, verdict: "PASS" });
  });

  test("level 3 fails when the note points at another handle", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel3(store, LEVEL3_TEXT);
    const row = store.db!.query<{ note: string }>("SELECT note FROM context_originals WHERE handle = ?").get([handle])!;
    store.db!.run("UPDATE context_originals SET note = ? WHERE handle = ?", [
      row.note.replace(handle, "0123456789abcdef"),
      handle,
    ]);
    const report = auditCompressionContracts(store);
    expect(report.items[0]!.verdict).toBe("FAIL");
    expect(report.items[0]!.reason).toBe("missing or incorrect recovery reference");
  });

  test("level 3 fails when the contract's recovery reference is missing", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel3(store, LEVEL3_TEXT);
    store.db!.run("UPDATE context_originals SET contract = ? WHERE handle = ?", [
      JSON.stringify({ level: 3, declaredFormatting: [], omitted: { lines: 8 } }),
      handle,
    ]);
    const report = auditCompressionContracts(store);
    expect(report.items[0]!.verdict).toBe("FAIL");
    expect(report.items[0]!.reason).toBe("missing or incorrect recovery reference");
  });

  test("level 3 fails when the note has no recovery reference at all", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel3(store, LEVEL3_TEXT);
    store.db!.run("UPDATE context_originals SET note = ? WHERE handle = ?", [
      "[muse: level 3, focused: kept two of many lines]",
      handle,
    ]);
    const report = auditCompressionContracts(store);
    expect(report.items[0]!.verdict).toBe("FAIL");
    expect(report.items[0]!.reason).toBe("missing or incorrect recovery reference");
  });

  test("an unsupported declared representation fails closed", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const res = putOriginal(store, {
      text: "original",
      shown: "compressed",
      source: "test",
      contractLevel: 1,
      contract: { level: 1, declaredFormatting: ["mystery-transform"], omitted: {} },
    });
    const item = verifyStoredOriginal(
      store.db!.query<any>("SELECT * FROM context_originals WHERE handle = ?").get([res.handle]),
      "original",
    );
    expect(item).toEqual({
      handle: res.handle!,
      level: 1,
      verdict: "FAIL",
      reason: "unsupported representation",
    });
  });

  test("a stored row with no view and missing spilled bytes fail closed", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const noView = putOriginal(store, { text: "unshown", source: "test", contractLevel: 2 });
    const row = store.db!.query<any>("SELECT * FROM context_originals WHERE handle = ?").get([noView.handle]);
    expect(verifyStoredOriginal(row, "unshown")).toEqual({
      handle: noView.handle!,
      level: 2,
      verdict: "FAIL",
      reason: "no stored view to verify",
    });

    const huge = `missing-file-${"q".repeat(270 * 1024)}`;
    const spilled = produceShortenedView(store, {
      text: huge,
      shown: "head",
      source: "test_level3",
      level: 3,
      omitted: { characters: huge.length - 4 },
    });
    const spilledRow = store.db!.query<any>("SELECT * FROM context_originals WHERE handle = ?").get([spilled.handle]);
    unlinkSync(spilledRow.content_path);
    const report = auditCompressionContracts(store);
    const bad = report.items.find((item) => item.handle === spilled.handle)!;
    expect(bad.verdict).toBe("FAIL");
    expect(bad.reason).toBe("original bytes are missing");
  });

  test("secret-bearing output leaves no row to audit and does not fail the audit", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const res = produceShortenedView(store, {
      text: "token ghp_123456789012345678901234567890123456",
      shown: "token [redacted]",
      source: "test",
      level: 3,
      omitted: { lines: 1 },
    });
    expect(res.stored).toBe(false);
    const report = auditCompressionContracts(store);
    expect(report.items).toEqual([]);
    expect(report.fail).toBe(0);
  });

  test("audit output is deterministic across repeated runs", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    storeLevel1(store, LEVEL1_TEXT);
    storeLevel2(store, LEVEL2_TEXT);
    storeLevel3(store, LEVEL3_TEXT);
    const a = auditCompressionContracts(store);
    const b = auditCompressionContracts(store);
    expect(a).toEqual(b);
    expect(formatCompressionAuditReport(a)).toBe(formatCompressionAuditReport(b));
    expect(formatCompressionAuditReport(a).split("\n").pop()).toBe("summary: 3 pass, 0 fail, 0 unverifiable");
  });

  test("project filtering skips originals belonging to other projects", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const compressed = compressPromptContext(LEVEL1_TEXT, { level: "light" });
    produceShortenedView(store, {
      text: LEVEL1_TEXT,
      shown: compressed.compressed,
      source: "test",
      project: "alpha",
      level: 1,
      declaredFormatting: compressed.contract.declaredFormatting,
    });
    produceShortenedView(store, {
      text: "### User Profile & Preferences (USER.md)\n\nprofile fact",
      shown: "### User Profile\n\nprofile fact",
      source: "test",
      project: "beta",
      level: 1,
      declaredFormatting: [
        "whitespace",
        "blank-lines",
        "decorative-separators",
        "header-labels",
      ],
    });
    expect(auditCompressionContracts(store).items).toHaveLength(2);
    expect(auditCompressionContracts(store, { project: "alpha" }).items).toHaveLength(1);
  });

  test("health gate aggregates compression audit failures", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel1(store, LEVEL1_TEXT);
    store.db!.run("UPDATE context_originals SET shown = ? WHERE handle = ?", ["broken view", handle]);
    const health = evaluateProjectHealth(store, root);
    expect(health.pillars.store_integrity.metrics.compression_contracts_checked).toBe(1);
    expect(health.pillars.store_integrity.metrics.compression_contract_failures).toBe(1);
    expect(
      health.pillars.store_integrity.remediation_items.some((item) =>
        item.includes("compression contract audit"),
      ),
    ).toBe(true);
    expect(health.pillars.store_integrity.score).toBeLessThan(100);
  });

  test("memory_audit mode='compression' returns the deterministic report", async () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel1(store, LEVEL1_TEXT);
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const ctx = {
      name: "memory_verify",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    const res = await dispatchToolCall({ action: "audit", mode: "compression" }, ctx);
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(res.content[0]!.text);
    expect(payload.pass).toBe(1);
    expect(payload.fail).toBe(0);
    expect(payload.items[0].handle).toBe(handle);
    expect(payload.text).toContain(`${handle}  level 1  PASS`);
    expect(payload.text).toContain("summary: 1 pass, 0 fail, 0 unverifiable");
  });

  test("CLI memory audit --compression exits 0 on pass and 1 on fail", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const handle = storeLevel1(store, LEVEL1_TEXT);
    // Make sure the first spawn sees the same DB file; close pool before CLI.
    (store.db as any)?.close?.();
    const pass = spawnSync("bun", [BIN, "audit", "--compression"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(pass.status).toBe(0);
    expect(pass.stdout).toContain(`${handle}  level 1  PASS`);
    expect(pass.stdout).toContain("summary: 1 pass, 0 fail, 0 unverifiable");

    // Tamper from a reopened store.
    const reopened = openStore(memoryDir);
    reopened.db!.run("UPDATE context_originals SET shown = ? WHERE handle = ?", ["broken", handle]);
    (reopened.db as any)?.close?.();
    const fail = spawnSync("bun", [BIN, "audit", "--compression"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(fail.status).toBe(1);
    expect(fail.stdout).toContain("FAIL");
  });
});
