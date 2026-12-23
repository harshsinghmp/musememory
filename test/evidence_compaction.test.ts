import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, save, get, list } from "../src/store.ts";
import { recordObservation, listObservations } from "../src/learning/observation.ts";
import {
  compactEvidence,
  formatEvidenceCompactionReport,
  getRetainedEvidenceBytes,
} from "../src/compaction/evidence.ts";
import { putOriginal, readOriginalText } from "../src/context/originals.ts";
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

function oldIso(daysAgo: number, now: Date): string {
  return new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
}

describe("T-620: evidence compaction with protections", () => {
  test("dry run writes nothing and --apply compacts eligible rows idempotently", () => {
    const { root, store } = setupStore();
    const now = new Date("2026-12-21T00:00:00.000Z");

    const rawTranscriptPath = join(root, "session-old.jsonl");
    const bigSessionText = "session log line\n".repeat(18_000).trim(); // ~306 KiB
    writeFileSync(rawTranscriptPath, bigSessionText, "utf8");

    const oldSession = propose(store, {
      title: "Aged session",
      content: bigSessionText,
      project: "p",
      type: "session",
      source: rawTranscriptPath,
      confirmed: false,
      skipRetentionGate: true,
    });
    save(store, { ...get(store, oldSession.id)!, created_at: oldIso(200, now) });

    // Lesson-referenced session: 60 days old (qualifies at 45d threshold).
    const lessonSessionPath = join(root, "session-lesson.jsonl");
    writeFileSync(lessonSessionPath, bigSessionText, "utf8");
    const lessonSession = propose(store, {
      title: "Lesson session",
      content: bigSessionText,
      project: "p",
      type: "session",
      source: lessonSessionPath,
      confirmed: false,
      skipRetentionGate: true,
    });
    save(store, { ...get(store, lessonSession.id)!, created_at: oldIso(60, now) });
    propose(store, {
      title: "Confirmed lesson referencing session",
      content: "Lesson text",
      project: "p",
      type: "negative",
      confirmed: true,
      linked_memory_ids: [lessonSession.id],
    });

    // Missing backing file session: must NOT be selected.
    const missingSession = propose(store, {
      title: "Missing backing session",
      content: bigSessionText,
      project: "p",
      type: "session",
      source: join(root, "does-not-exist.jsonl"),
      confirmed: false,
      skipRetentionGate: true,
    });
    save(store, { ...get(store, missingSession.id)!, created_at: oldIso(250, now) });

    // Successful bulky command output (> 64 KiB).
    const bigOkOutput = `HEAD_MARKER\n${"ok output line\n".repeat(5_500)}TAIL_MARKER\n`;
    const okObs = recordObservation(store, {
      source: "tool",
      project: "p",
      raw: bigOkOutput,
      summary: "bun test",
      metadata: { exit_code: 0, command: "bun test" },
    });

    // Originals buffer must stay untouched.
    const origHandle = putOriginal(store, { text: bigOkOutput, source: "test" }).handle!;

    const beforeBytes = getRetainedEvidenceBytes(store).totalBytes;

    // 1. Dry run (default)
    const dry = compactEvidence(store, { now });
    expect(dry.dryRun).toBe(true);
    expect(dry.wouldCompact).toBe(3); // oldSession, lessonSession, okObs
    expect(dry.compacted).toBe(0);
    expect(get(store, oldSession.id)!.content).toBe(bigSessionText);
    expect(listObservations(store).find((o) => o.id === okObs.id)!.raw).toBe(bigOkOutput);
    expect(formatEvidenceCompactionReport(dry)).toContain("Apply with: memory compact --apply");

    // 2. Apply
    const applied = compactEvidence(store, { apply: true, now });
    expect(applied.dryRun).toBe(false);
    expect(applied.compacted).toBe(3);

    // Rows still exist and are searchable; raw files untouched; original byte count preserved.
    const afterOld = get(store, oldSession.id)!;
    expect(afterOld.content).toContain("[COMPACTED:");
    expect(afterOld.original_bytes).toBe(Buffer.byteLength(bigSessionText, "utf8"));
    expect(readFileSync(rawTranscriptPath, "utf8")).toBe(bigSessionText);

    const afterLessonSess = get(store, lessonSession.id)!;
    expect(afterLessonSess.content).toContain("[COMPACTED:");

    const afterMissing = get(store, missingSession.id)!;
    expect(afterMissing.content).toBe(bigSessionText);

    const afterObs = listObservations(store).find((o) => o.id === okObs.id)!;
    expect(afterObs.raw).toContain("HEAD_MARKER");
    expect(afterObs.raw).toContain("[COMPACTED:");
    expect(afterObs.raw).toContain("TAIL_MARKER");
    expect(afterObs.metadata?.original_bytes).toBe(Buffer.byteLength(bigOkOutput, "utf8"));

    expect(readOriginalText(store, origHandle)).toBe(bigOkOutput);
    expect(getRetainedEvidenceBytes(store).totalBytes).toBe(beforeBytes);

    // 3. Idempotent re-apply
    const second = compactEvidence(store, { apply: true, now });
    expect(second.compacted).toBe(0);
    expect(second.wouldCompact).toBe(0);
    expect(list(store).some((e) => e.id === oldSession.id)).toBe(true);
  });

  test("protects failures, error-fingerprinted runs, pinned, lessons, confirmed refs, and open cases", () => {
    const { store } = setupStore();
    const now = new Date("2026-12-21T00:00:00.000Z");
    const bulky = "x".repeat(80 * 1024);

    const failureObs = recordObservation(store, {
      source: "test",
      project: "p",
      raw: bulky,
      metadata: { exit_code: 1, error_fingerprint: "err_abc" },
    });
    const openCaseObs = recordObservation(store, {
      source: "tool",
      project: "p",
      raw: bulky,
      metadata: { exit_code: 0, case_status: "open" },
    });
    const refObs = recordObservation(store, {
      source: "tool",
      project: "p",
      raw: bulky,
      metadata: { exit_code: 0 },
    });

    const pinned = propose(store, {
      title: "Pinned bulky",
      content: "y".repeat(300 * 1024),
      project: "p",
      type: "session",
      confirmed: false,
      tags: ["pinned"],
    });
    save(store, { ...get(store, pinned.id)!, pinned: true, created_at: oldIso(300, now) });

    const failureMem = propose(store, {
      title: "Failure bulky",
      content: "y".repeat(300 * 1024),
      project: "p",
      type: "failure",
      confirmed: false,
    });
    save(store, { ...get(store, failureMem.id)!, created_at: oldIso(300, now) });

    const lessonMem = propose(store, {
      title: "Lesson bulky",
      content: "y".repeat(300 * 1024),
      project: "p",
      type: "negative",
      confirmed: true,
    });
    save(store, { ...get(store, lessonMem.id)!, created_at: oldIso(300, now) });

    propose(store, {
      title: "Confirmed entry referencing observation",
      content: "Cites tool output",
      project: "p",
      type: "discovery",
      confirmed: true,
      evidence: [{ id: "e1", type: "observed", source: refObs.id, timestamp: now.toISOString() }],
    });

    const res = compactEvidence(store, { apply: true, now });
    expect(res.compacted).toBe(0);
    expect(res.skipped).toBeGreaterThanOrEqual(6);

    const obsById = new Map(listObservations(store).map((o) => [o.id, o]));
    expect(obsById.get(failureObs.id)!.raw).toBe(bulky);
    expect(obsById.get(openCaseObs.id)!.raw).toBe(bulky);
    expect(obsById.get(refObs.id)!.raw).toBe(bulky);
    expect(get(store, pinned.id)!.compacted_at).toBeUndefined();
    expect(get(store, failureMem.id)!.compacted_at).toBeUndefined();
    expect(get(store, lessonMem.id)!.compacted_at).toBeUndefined();
  });
});
