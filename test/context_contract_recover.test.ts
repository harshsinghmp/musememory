import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore, list, type Store } from "../src/store.ts";
import { putOriginal, handleFor, readOriginalText } from "../src/context/originals.ts";
import { recoverOriginal, selectJsonPath } from "../src/context/recover.ts";
import { TOOL_ANNOTATIONS } from "../src/mcp/annotations.ts";
import { makeTempRoot } from "./helpers.ts";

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

function storeText(store: Store, text: string, shown?: string): string {
  return putOriginal(store, { text, shown, source: "test", contractLevel: 3 }).handle!;
}

describe("T-603: memory_more paging", () => {
  test("default page is bounded and prints the exact next call", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const text = Array.from({ length: 150 }, (_, i) => `line ${i + 1}`).join("\n");
    const handle = storeText(store, text);
    const first = recoverOriginal(store, { handle });
    expect(first.ok).toBe(true);
    expect(first.text).toContain("[lines 1-60 of 150]");
    expect(first.text).toContain("1: line 1");
    expect(first.text).toContain("60: line 60");
    expect(first.text).not.toContain("61: line 61");
    expect(first.text).toContain(
      `[… lines 1-60 of 150; next: memory_more(handle='${handle}', start_line=61)]`,
    );

    const second = recoverOriginal(store, { handle, start_line: 61, max_lines: 60 });
    expect(second.text).toContain("[lines 61-120 of 150]");
    const third = recoverOriginal(store, { handle, start_line: 121, max_lines: 60 });
    expect(third.text).toContain("150: line 150");
    expect(third.text).toContain("[end of 150 lines]");
  });

  test("max_lines is clamped to the page budget", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const text = Array.from({ length: 500 }, (_, i) => `row ${i + 1}`).join("\n");
    const handle = storeText(store, text);
    const page = recoverOriginal(store, { handle, max_lines: 100000 });
    expect(page.text).toContain("[lines 1-200 of 500]");
    expect(page.text).not.toContain("201: row 201");
  });

  test("a single overlong line shows its head and says how to reach the rest", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const long = "z".repeat(5000);
    const handle = storeText(store, `${long}\nnext line`);
    const page = recoverOriginal(store, { handle });
    expect(page.text).toContain("z".repeat(100));
    expect(page.text).not.toContain("z".repeat(4001));
    expect(page.text).toContain("line 1 is 5000 characters");
    expect(page.text).toContain("grep, item, record or path");
  });
});

describe("T-603: memory_more grep", () => {
  function grepFixture(store: Store): { handle: string; text: string } {
    const lines = Array.from({ length: 250 }, (_, i) => `log line ${i + 1}: all quiet`);
    lines[211] = "request to db-2 timeout after 30s";
    lines[212] = "  caused by: connection refused";
    lines[4] = "early warning: timeout budget is 30s";
    lines[5] = "detail line for early warning";
    lines[6] = "trailing detail for early warning";
    const text = lines.join("\n");
    return { handle: storeText(store, text), text };
  }

  test("case-insensitive matches are numbered with 2 before and 3 after lines", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const { handle } = grepFixture(store);
    const res = recoverOriginal(store, { handle, grep: "TIMEOUT" });
    expect(res.ok).toBe(true);
    expect(res.text).toContain("212: request to db-2 timeout after 30s");
    expect(res.text).toContain("213-   caused by: connection refused");
    expect(res.text).toContain("210-");
    expect(res.text).toContain("215-");
    expect(res.text).not.toContain("216-");
    expect(res.text).toContain('[2 of 250 lines match "TIMEOUT"');
    expect(res.text).toContain("'N-' lines are the lines around each match");
  });

  test("phrase miss falls back to word alternatives and says so", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const { handle } = grepFixture(store);
    const res = recoverOriginal(store, { handle, grep: "timeout refused" });
    expect(res.ok).toBe(true);
    expect(res.text).toContain("212: request to db-2 timeout after 30s");
    expect(res.text).toContain("213-   caused by: connection refused");
    expect(res.text).toContain('match "timeout|refused"');
    expect(res.text).toContain("matched after fallback");
    expect(res.text).toContain('3 of 250 lines match "timeout|refused"');
  });

  test("explicit a|b alternatives are honoured", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const { handle } = grepFixture(store);
    const res = recoverOriginal(store, { handle, grep: "finished|refused" });
    expect(res.ok).toBe(true);
    expect(res.text).toContain("213:   caused by: connection refused");
    expect(res.text).toContain('match "finished|refused"');
  });

  test("more than 10 matches are capped with a narrowing hint", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const text = Array.from({ length: 40 }, (_, i) => `match item ${i + 1}`).join("\n");
    const handle = storeText(store, text);
    const res = recoverOriginal(store, { handle, grep: "match item" });
    expect(res.text).toContain("40 of 40 lines match");
    expect(res.text).toContain("showing the first 10");
    expect(res.text).toContain("narrow the query");
  });

  test("no match explains what to try next", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const { handle } = grepFixture(store);
    const res = recoverOriginal(store, { handle, grep: "nonexistent-xyz" });
    expect(res.ok).toBe(true);
    expect(res.text).toContain('no line contains "nonexistent-xyz"');
    expect(res.text).toContain("Try a shorter fragment");
    expect(res.text).toContain("[0 of 250 lines match");
  });
});

describe("T-603: memory_more about", () => {
  test("returns only paragraphs the shown view did not already contain", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const p1 = "alpha paragraph shown in the view";
    const p2 = "alpha paragraph omitted with the answer detail";
    const p3 = "beta unrelated filler paragraph";
    const text = [p1, p2, p3].join("\n\n");
    const handle = storeText(store, text, p1);
    const res = recoverOriginal(store, { handle, about: "alpha answer" });
    expect(res.ok).toBe(true);
    expect(res.text).not.toContain(p1);
    expect(res.text).toContain(p2);
    expect(res.text).not.toContain(p3);
    expect(res.text).toContain("[paragraph 2]");
    expect(res.text).toContain("1 of 1 matching paragraphs");
  });

  test("budget bounds output and reports the full-text page call", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const paragraphs = Array.from({ length: 30 }, (_, i) => `retry policy paragraph ${i}\n${"detail ".repeat(120)}`);
    const text = paragraphs.join("\n\n");
    const handle = storeText(store, text);
    const res = recoverOriginal(store, { handle, about: "retry policy" });
    expect(res.ok).toBe(true);
    expect(res.text.length).toBeLessThan(6500);
    expect(res.text).toContain(`memory_more(handle='${handle}', start_line=1)`);
    expect(res.text).toMatch(/matching paragraphs/);
  });

  test("no matching paragraph offers grep or paging", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeText(store, "one paragraph\n\nanother paragraph");
    const res = recoverOriginal(store, { handle, about: "zzzz" });
    expect(res.text).toContain("no paragraph outside the view matches");
    expect(res.text).toContain("memory_more(handle=");
  });
});

describe("T-603: structured JSON access", () => {
  const json = JSON.stringify(
    {
      items: [
        { id: "m_1", status: "ok", tags: ["a", "b"] },
        { id: "m_2", status: "failed", tags: ["c"] },
        { id: "m_3", status: "ok", tags: [] },
        { id: "dup", status: "failed", tags: ["d"] },
        { id: "dup", status: "failed", tags: ["e"] },
      ],
      meta: { version: 2 },
    },
    null,
    2,
  );

  test("item by index and out-of-range explanation", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeText(store, JSON.stringify([{ id: "a" }, { id: "b" }]));
    const ok = recoverOriginal(store, { handle, item: 1 });
    expect(ok.ok).toBe(true);
    expect(JSON.parse(ok.text)).toEqual({ id: "b" });
    const oob = recoverOriginal(store, { handle, item: 9 });
    expect(oob.text).toContain("item 9 is out of range");
    expect(oob.text).toContain("this array has 2 items");
  });

  test("record finds a unique item, reports a miss, and lists ambiguity choices", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeText(store, json);
    const ok = recoverOriginal(store, { handle, record: "id m_2" });
    expect(JSON.parse(ok.text)).toEqual({ id: "m_2", status: "failed", tags: ["c"] });
    const miss = recoverOriginal(store, { handle, record: "id nope" });
    expect(miss.text).toContain('no record with id="nope"');
    expect(miss.text).toContain("Keys in the first item: id, status, tags");
    const ambiguous = recoverOriginal(store, { handle, record: "id dup" });
    expect(ambiguous.text).toContain("ambiguous");
    expect(ambiguous.text).toContain("2 items match");
    expect(ambiguous.text).toContain("Narrow with another field");
  });

  test("field lists names or distinct values across items", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeText(store, json);
    const names = recoverOriginal(store, { handle, field: true });
    expect(names.text).toContain("top-level fields: items, meta");
    const values = recoverOriginal(store, { handle, field: "status" });
    expect(values.text).toContain('field "status" across 5 items');
    expect(values.text).toContain('"ok"');
    expect(values.text).toContain('"failed"');
    const missing = recoverOriginal(store, { handle, field: "nope" });
    expect(missing.text).toContain('no field "nope"');
  });

  test("path selects nested values and reports clear errors", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeText(store, json);
    const selected = recoverOriginal(store, { handle, path: "$.items[0].tags" });
    expect(JSON.parse(selected.text)).toEqual(["a", "b"]);
    const nested = recoverOriginal(store, { handle, path: "$.meta.version" });
    expect(nested.text).toBe("2");
    const bad = recoverOriginal(store, { handle, path: "items[0]" });
    expect(bad.text).toContain('path must start with "$"');
    const unknownKey = recoverOriginal(store, { handle, path: "$.missing" });
    expect(unknownKey.text).toContain('no key "missing"');
    expect(unknownKey.text).toContain("available keys: items, meta");
    const badIndex = recoverOriginal(store, { handle, path: "$.items[99]" });
    expect(badIndex.text).toContain("index [99] is out of range");
  });

  test("selectJsonPath handles bracket keys and rejects malformed paths", () => {
    expect(selectJsonPath({ "a-b": { c: [1, 2] } }, "$['a-b'].c[1]")).toEqual({ ok: true, value: 2 });
    const malformed = selectJsonPath({ a: 1 }, "$..a");
    expect(malformed.ok).toBe(false);
  });

  test("structured selectors on non-JSON text say so", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = storeText(store, "plain text\nnot json");
    const res = recoverOriginal(store, { handle, item: 0 });
    expect(res.text).toContain("not JSON");
    expect(res.text).toContain("Try grep or about");
  });
});

describe("T-603: read-only recovery and tool wiring", () => {
  test("recovery leaves the original and the store untouched", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const text = "a line\n\nanother paragraph with timeout";
    const handle = storeText(store, text);
    const before = readOriginalText(store, handle);
    recoverOriginal(store, { handle });
    recoverOriginal(store, { handle, grep: "timeout" });
    recoverOriginal(store, { handle, about: "timeout" });
    expect(readOriginalText(store, handle)).toBe(before);
    expect(list(store).length).toBe(0);
  });

  test("missing and malformed handles explain the cause", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const bad = recoverOriginal(store, { handle: "nope" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("handle must be 16 lowercase hex characters");
    const missing = recoverOriginal(store, { handle: "0123456789abcdef" });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('nothing is stored under handle "0123456789abcdef"');
    expect(missing.error).toContain("Run the command again");
  });

  test("unknown handle derived from text is absent until stored", () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const handle = handleFor("not yet stored");
    expect(recoverOriginal(store, { handle }).ok).toBe(false);
  });

  test("memory_more is annotated read-only and routed through dispatch", async () => {
    expect(TOOL_ANNOTATIONS.memory_context?.readOnlyHint).toBe(true);
    expect(TOOL_ANNOTATIONS.memory_context?.destructiveHint).toBe(false);
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const handle = storeText(store, "needle in original haystack");
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const ctx = {
      name: "memory_context",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    const res = await dispatchToolCall({ action: "more", handle, grep: "needle" }, ctx);
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain("1: needle in original haystack");
    const bad = await dispatchToolCall({ action: "more", handle: "bad" }, ctx);
    expect(bad.isError).toBe(true);
  });
});
