import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore } from "../src/store.ts";
import { produceShortenedView } from "../src/context/producers.ts";
import { recoverOriginal } from "../src/context/recover.ts";
import {
  formatContextGain,
  markHandleRecovered,
  meterFilePath,
  recordContextSaving,
  summarizeContextMeter,
} from "../src/context/meter.ts";
import { STUDIO_ROUTES } from "../src/ui/routes.ts";
import { makeTempRoot } from "./helpers.ts";

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

function setupStore() {
  const root = makeTempRoot();
  cleanups.push(root);
  const memoryDir = join(root, ".memory");
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  return { root, memoryDir, store: openStore(memoryDir) };
}

describe("T-609: context savings meter and studio panel data", () => {
  test("records savings without prompt text, flips recovered once per handle, and matches Studio API", async () => {
    const { memoryDir, store } = setupStore();
    const secretMarker = "UNIQUE_TOOL_OUTPUT_TEXT_NEVER_LOGGED";
    const fullText = `${secretMarker}\n${"alpha beta gamma delta\n".repeat(120)}`;
    const shownText = `${secretMarker}\n[summary]`;

    const view = produceShortenedView(store, {
      text: fullText,
      shown: shownText,
      source: "recall",
      level: 3,
      kept: "1 of 121 lines",
      omitted: { lines: 120 },
    });
    expect(view.stored).toBe(true);
    const handle = view.handle!;

    // Raw meter log must never contain prompt or tool-result text.
    const rawLog = readFileSync(meterFilePath(memoryDir), "utf8");
    expect(rawLog).not.toContain(secretMarker);

    // Recovering twice counts recovered EXACTLY once.
    expect(recoverOriginal(store, { handle, start_line: 1, max_lines: 5 }).ok).toBe(true);
    expect(recoverOriginal(store, { handle, start_line: 2, max_lines: 5 }).ok).toBe(true);
    expect(markHandleRecovered(store, handle)).toBe(false);

    // Add an older record from last month so today/week/allTime differ cleanly.
    const now = new Date("2026-12-21T12:00:00.000Z");
    recordContextSaving(store, {
      source: "compress",
      tool: "compress",
      tokens_in: 1000,
      tokens_out: 200,
      method: "level2",
      handle: "0000000000000001",
      now: new Date("2026-11-01T00:00:00.000Z"),
    });

    const summary = summarizeContextMeter(store, { now, referencePricePerMillion: 3.0 });
    expect(summary.today.shortened).toBe(1);
    expect(summary.today.recovered).toBe(1);
    expect(summary.today.tokensSaved).toBeGreaterThan(0);
    expect(summary.allTime.shortened).toBe(2);
    expect(summary.allTime.recovered).toBe(1);
    expect(summary.bySource.recall?.recovered).toBe(1);
    expect(summary.bySource.compress?.tokensSaved).toBe(800);
    expect(formatContextGain(summary)).toContain("memory gain");
    expect(formatContextGain(summary)).toContain("1 recovered");

    // Studio endpoint reads the exact same summary data.
    const handler = STUDIO_ROUTES.get("GET /api/context-savings");
    expect(handler).toBeDefined();
    let captured: unknown = null;
    await handler!(
      {} as any,
      {} as any,
      { store, json: (_status: number, body: unknown) => { captured = body; } } as any,
    );
    expect((captured as any).allTime.shortened).toBe(2);
    expect((captured as any).allTime.recovered).toBe(1);
  });
});
