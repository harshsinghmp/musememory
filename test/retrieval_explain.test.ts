import { describe, test, expect, afterEach } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, save } from "../src/store.ts";
import { computeFactors, queryContext, sortCandidates } from "../src/retrieval.ts";
import {
  EXPLAIN_SIGNAL_ORDER,
  buildIndexExplain,
  formatHitExplain,
} from "../src/retrieval/explain.ts";
import { hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { SEARCH_OUTPUT_SCHEMA } from "../src/mcp/output-schemas.ts";
import { handleRecallCommand, handleSearchCommand } from "../src/cli/retrieval.ts";
import { parseFlags } from "../src/cli/shared.ts";
import type { MemoryEntry } from "../src/types.ts";
import { makeTempRoot } from "./helpers.ts";

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

const FIXED_NOW = Date.parse("2026-12-20T00:00:00Z");

function makeEntry(overrides: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: "m_base",
    title: "Base memory",
    content: "Retry policy uses exponential backoff.",
    project: "demo",
    status: "active",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

function captureLogs(fn: () => Promise<number> | number): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  return Promise.resolve(fn())
    .then((code) => ({ code, out: lines.join("\n") }))
    .finally(() => {
      console.log = orig;
    });
}

function assertKeysMatchSchema(obj: unknown, schema: Record<string, unknown>, path = "root"): void {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (obj === null) {
    expect(types.includes("null"), `${path} null`).toBe(true);
    return;
  }
  if (types.includes("array")) {
    expect(Array.isArray(obj), `${path} array`).toBe(true);
    const items = schema.items as Record<string, unknown> | undefined;
    if (items) {
      for (let i = 0; i < (obj as unknown[]).length; i++) {
        assertKeysMatchSchema((obj as unknown[])[i], items, `${path}[${i}]`);
      }
    }
    return;
  }
  if (types.includes("object")) {
    expect(typeof obj === "object" && !Array.isArray(obj), `${path} object`).toBe(true);
    const rec = obj as Record<string, unknown>;
    const req = (schema.required as string[] | undefined) ?? [];
    for (const k of req) {
      expect(k in rec, `${path} missing required ${k}`).toBe(true);
    }
    const props = (schema.properties as Record<string, Record<string, unknown>> | undefined) ?? {};
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(rec)) {
        expect(k in props, `${path} unexpected key ${k}`).toBe(true);
      }
    }
    for (const [k, v] of Object.entries(rec)) {
      if (v !== undefined && props[k]) {
        assertKeysMatchSchema(v, props[k], `${path}.${k}`);
      }
    }
    return;
  }
  if (types.includes("integer")) {
    expect(Number.isInteger(obj), `${path} integer`).toBe(true);
    return;
  }
  if (types.includes("number")) {
    expect(typeof obj === "number" && Number.isFinite(obj), `${path} number`).toBe(true);
    return;
  }
  if (types.includes("boolean")) {
    expect(typeof obj === "boolean", `${path} boolean`).toBe(true);
    return;
  }
  if (types.includes("string")) {
    expect(typeof obj === "string", `${path} string`).toBe(true);
  }
}

describe("T-615: retrieval explain mode", () => {
  test("every factor in computeFactors appears exactly once in deterministic order and reproduces score", () => {
    const rich = makeEntry({
      id: "m_rich",
      title: "RetryPolicy backoff guide",
      content: "Configure retry backoff with RetryPolicy and jitter in src/http/client.ts.",
      status: "confirmed",
      type: "fix",
      source: "user",
      salience: 0.8,
      reinforcement: 2,
      due_at: "2026-12-22T00:00:00Z",
      access_count: 4,
      last_accessed_at: "2026-12-19T00:00:00Z",
      utility: {
        retrieval_count: 5,
        application_count: 3,
        successful_applications: 3,
        failed_applications: 0,
        regressions: 0,
        contradictions: 0,
        reuse_success_rate: 1.0,
        roi_score: 0.9,
      },
      verification: { level: "user-confirmed", method: "test" },
      graph: {
        provider: "codegraph",
        symbol_names: ["RetryPolicy"],
        affected_paths: ["src/http/client.ts"],
      },
      evidence: [{ source: "src/http/client.ts", kind: "file" } as any],
    });
    const minimal = makeEntry({
      id: "m_min",
      title: "Unrelated note",
      content: "Something completely separate about UI layout.",
      status: "active",
    });

    const queryTokens = ["retry", "backoff", "retrypolicy"];
    const semanticScores = new Map<string, number>([["m_rich", 0.62]]);
    const withoutExplain = sortCandidates([rich, minimal], queryTokens, FIXED_NOW, semanticScores);
    const withExplain = sortCandidates([rich, minimal], queryTokens, FIXED_NOW, semanticScores, undefined, undefined, true);

    // Explain never changes ranking or scores.
    expect(withExplain.map((r) => r.entry.id)).toEqual(withoutExplain.map((r) => r.entry.id));
    expect(withExplain.map((r) => r.score)).toEqual(withoutExplain.map((r) => r.score));

    for (const hit of withExplain) {
      const explain = hit.explain!;
      expect(explain).toBeDefined();
      expect(explain.scorer).toBe("additive");
      expect(explain.signals.map((s) => s.factor)).toEqual([...EXPLAIN_SIGNAL_ORDER]);
      // Exact uniqueness.
      expect(new Set(explain.signals.map((s) => s.factor)).size).toBe(EXPLAIN_SIGNAL_ORDER.length);
      // Sum reproduces reported score within epsilon.
      const sigSum = explain.signals.reduce((acc, s) => acc + s.contribution, 0);
      const adjSum = explain.adjustments.reduce((acc, a) => acc + a.contribution, 0);
      expect(Math.abs(sigSum - explain.signals_total)).toBeLessThan(1e-9);
      expect(Math.abs(adjSum - explain.adjustments_total)).toBeLessThan(1e-9);
      expect(Math.abs(sigSum + adjSum - hit.score)).toBeLessThan(1e-9);
      // Non-additive factors remain marked inapplicable.
      const accessBoost = explain.signals.find((s) => s.factor === "accessBoost")!;
      const recentAccess = explain.signals.find((s) => s.factor === "recentAccessBoost")!;
      expect(accessBoost.applicable).toBe(false);
      expect(recentAccess.applicable).toBe(false);
    }

    // Sanity check: signals_total equals computeFactors().totalScore directly.
    const richFactors = computeFactors(rich, queryTokens, {
      now: FIXED_NOW,
      semanticScore: 0.62,
    });
    expect(Math.abs(withExplain[0]!.explain!.signals_total - richFactors.totalScore)).toBeLessThan(1e-9);
  });

  test("conditionalRerank adjustment reconciles sum to final reported score", () => {
    const a = makeEntry({
      id: "m_tie_a",
      title: "Tie alpha",
      content: "backoff retry policy alpha",
      status: "active",
      salience: 0.2,
      verification: { level: "unverified" },
      updated_at: "2026-12-19T00:00:00Z",
    });
    const b = makeEntry({
      id: "m_tie_b",
      title: "Tie beta",
      content: "backoff retry policy beta",
      status: "active",
      salience: 0,
      verification: { level: "unverified" },
      updated_at: "2026-12-18T00:00:00Z",
    });

    const plain = sortCandidates([a, b], ["backoff", "retry"], FIXED_NOW);
    const explained = sortCandidates([a, b], ["backoff", "retry"], FIXED_NOW, undefined, undefined, undefined, true);
    expect(explained.map((r) => r.entry.id)).toEqual(plain.map((r) => r.entry.id));
    expect(explained.map((r) => r.score)).toEqual(plain.map((r) => r.score));

    for (const hit of explained) {
      const explain = hit.explain!;
      expect(explain.adjustments.some((adj) => adj.name === "conditional_rerank")).toBe(true);
      const total = explain.signals_total + explain.adjustments_total;
      expect(Math.abs(total - hit.score)).toBeLessThan(1e-9);
    }
  });

  test("unknown status, missing verification, and absent provenance are never inferred as positive matches", () => {
    const unknownEntry = makeEntry({
      id: "m_unknown",
      title: "Unknown status entry",
      content: "backoff retry details",
      status: "mystery_state" as any,
      source: undefined,
      provenance: undefined,
      verification: undefined,
    });
    const [hit] = sortCandidates([unknownEntry], ["backoff", "retry"], FIXED_NOW, undefined, undefined, undefined, true);
    const explain = hit!.explain!;

    expect(explain.status_known).toBe(false);
    expect(explain.verification_known).toBe(false);
    expect(explain.provenance.available).toBe(false);
    expect(explain.provenance.note).toContain("not inferred as positive match");

    const statusSig = explain.signals.find((s) => s.factor === "statusPenalty")!;
    const verifSig = explain.signals.find((s) => s.factor === "verificationBonus")!;
    const veracitySig = explain.signals.find((s) => s.factor === "veracityBonus")!;
    expect(statusSig.applicable).toBe(false);
    expect(statusSig.evidence).toContain("not inferred as positive match");
    expect(verifSig.applicable).toBe(false);
    expect(verifSig.evidence).toContain("not inferred as positive match");
    expect(veracitySig.applicable).toBe(false);
    expect(veracitySig.evidence).toContain("not inferred as positive match");
    expect(explain.signals_total).toBeCloseTo(hit!.score, 9);
  });

  test("prefer_observations adjustment reconciles score in queryContext", () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);
    save(
      store,
      makeEntry({
        id: "m_obs",
        type: "fix",
        title: "Observed retry backoff",
        content: "Observed exponential backoff retry fix in production logs.",
        source: "test",
        status: "confirmed",
      }),
    );
    save(
      store,
      makeEntry({
        id: "m_abstract",
        type: "discovery",
        title: "General retry note",
        content: "Exponential backoff retry policy helps stabilize transient failures.",
        status: "active",
      }),
    );

    const res = queryContext(store, "exponential backoff retry", {
      now: FIXED_NOW,
      prefer_observations: true,
      explain: true,
      recordAccess: false,
    });
    const obsHit = res.results.find((r) => r.entry.id === "m_obs")!;
    expect(obsHit.explain!.adjustments.some((a) => a.name === "observation_preference")).toBe(true);
    expect(obsHit.explain!.signals_total + obsHit.explain!.adjustments_total).toBeCloseTo(obsHit.score, 9);
  });

  test("hybridSearch fusion (linear, soft_or, rrf) and additive modes produce honest reconciling breakdowns", () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);
    propose(store, {
      project: "demo",
      title: "Backoff retry policy",
      content: "Retry requests with exponential backoff and jitter.",
      confirmed: true,
    });
    propose(store, {
      project: "demo",
      title: "Proxy timeout",
      content: "Upstream proxy timeout is configured to 30 seconds.",
      confirmed: true,
    });
    const index = rebuildIndex(store);
    saveIndex(index, memoryDir);

    for (const fusion of ["linear", "soft_or", "rrf"] as const) {
      const plain = hybridSearch(store, memoryDir, "exponential backoff retry", {
        fusion,
        now: FIXED_NOW,
      })!;
      const explained = hybridSearch(store, memoryDir, "exponential backoff retry", {
        fusion,
        now: FIXED_NOW,
        explain: true,
      })!;
      expect(explained.map((r) => r.entry.id)).toEqual(plain.map((r) => r.entry.id));
      expect(explained.map((r) => r.score)).toEqual(plain.map((r) => r.score));
      for (const hit of explained) {
        expect(hit.explain!.scorer).toBe("hybrid_fusion");
        expect(hit.explain!.signals_total + hit.explain!.adjustments_total).toBeCloseTo(hit.score, 9);
      }
    }

    const additive = hybridSearch(store, memoryDir, "exponential backoff retry", {
      scoring: "additive",
      now: FIXED_NOW,
      explain: true,
    })!;
    expect(additive.length).toBeGreaterThan(0);
    expect(additive[0]!.explain!.scorer).toBe("additive");
    expect(additive[0]!.explain!.signals.map((s) => s.factor)).toEqual([...EXPLAIN_SIGNAL_ORDER]);
    expect(additive[0]!.explain!.signals_total + additive[0]!.explain!.adjustments_total).toBeCloseTo(
      additive[0]!.score,
      9,
    );

    const idxExplain = buildIndexExplain({
      scorer: "tree_index",
      entry: additive[0]!.entry,
      score: 0.72,
      evidence: "tree shard score (depth=L2)",
    });
    expect(idxExplain.signals_total).toBeCloseTo(0.72, 9);
    expect(idxExplain.signals.length).toBe(1);
  });

  test("CLI recall/search --explain preserves normal lines and reports truncation and JSON schema", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);
    const longContent = [
      "Header paragraph about retry policy and backoff behavior.",
      "",
      "Unrelated paragraph one covering database migrations and column defaults.",
      "",
      "Unrelated paragraph two describing CSS layout spacing and typography.",
      "",
      "Unrelated paragraph three covering release tarballs and checksum files.",
      "",
      "Unrelated paragraph four describing desktop window sizing rules.",
      "",
      "Final paragraph explaining exponential backoff jitter during retries.",
    ].join("\n");
    const entry = propose(store, {
      project: "demo",
      title: "Retry policy guide",
      content: longContent,
      confirmed: true,
      source: "user",
    });

    // Seed an identical fresh store for plain vs explained so access telemetry
    // recorded by the first CLI invocation does not shift frequencyScore on the second.
    const rootExplain = makeTempRoot();
    cleanups.push(rootExplain);
    const memoryDirExplain = join(rootExplain, ".memory");
    mkdirSync(join(memoryDirExplain, "memories"), { recursive: true });
    const storeExplain = openStore(memoryDirExplain);
    save(storeExplain, { ...entry });
    copyFileSync(join(memoryDir, "audit.jsonl"), join(memoryDirExplain, "audit.jsonl"));

    const plainSearch = await captureLogs(() =>
      handleSearchCommand(parseFlags(["retry backoff", "--dir", root])),
    );
    const explainedSearch = await captureLogs(() =>
      handleSearchCommand(parseFlags(["retry backoff", "--dir", rootExplain, "--explain"])),
    );
    expect(plainSearch.code).toBe(0);
    expect(explainedSearch.code).toBe(0);
    // Normal lines are preserved inside explained output.
    for (const line of plainSearch.out.split("\n")) {
      expect(explainedSearch.out).toContain(line);
    }
    expect(explainedSearch.out).toContain("explain (additive,");
    expect(explainedSearch.out).toContain("baseApplicability");
    expect(explainedSearch.out).toContain("snippet: full");
    expect(explainedSearch.out).toContain("provenance: available");

    const jsonSearch = await captureLogs(() =>
      handleSearchCommand(parseFlags(["retry backoff", "--dir", root, "--explain", "--keep", "0.3", "--json"])),
    );
    expect(jsonSearch.code).toBe(0);
    const parsed = JSON.parse(jsonSearch.out);
    expect(parsed.results[0].id).toBe(entry.id);
    expect(parsed.results[0].explain.snippet.truncated).toBe(true);
    expect(parsed.results[0].explain.snippet.method).toBe("focus");
    expect(parsed.results[0].explain.provenance.available).toBe(true);
    expect(parsed.results[0].explain.signals_total + parsed.results[0].explain.adjustments_total).toBeCloseTo(
      parsed.results[0].score,
      9,
    );

    const explainedRecall = await captureLogs(() =>
      handleRecallCommand(parseFlags(["retry backoff", "--dir", root, "--explain"])),
    );
    expect(explainedRecall.code).toBe(0);
    expect(explainedRecall.out).toContain(entry.id);
    expect(explainedRecall.out).toContain("explain (additive,");
  });

  test("MCP search and memory_recall explain=true match schema and preserve ranking", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);
    writeFileSync(join(root, "retry.ts"), "export const backoff = 1;\n");
    const longBody = [
      "Overview of retry backoff settings.",
      "",
      "Filler paragraph alpha about build pipelines and docker layers.",
      "",
      "Filler paragraph beta about fonts and button colors.",
      "",
      "Filler paragraph gamma about icons and favicons.",
      "",
      "Filler paragraph delta about markdown tables.",
      "",
      "Exponential backoff retry caps at 30 seconds.",
    ].join("\n");
    propose(store, {
      project: "demo",
      title: "Backoff cap",
      content: longBody,
      confirmed: true,
      source: "user",
    });
    propose(store, {
      project: "demo",
      title: "Other retry note",
      content: "Simple retry wrapper without extra filler.",
      confirmed: true,
      source: "agent",
    });

    const ctx = {
      name: "memory_context",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };

    const plainRes = queryContext(store, "retry backoff", {
      now: FIXED_NOW,
      recordAccess: false,
    });
    const explainedRes = queryContext(store, "retry backoff", {
      now: FIXED_NOW,
      recordAccess: false,
      explain: true,
    });
    expect(explainedRes.results.map((r) => r.entry.id)).toEqual(plainRes.results.map((r) => r.entry.id));
    expect(explainedRes.results.map((r) => r.score)).toEqual(plainRes.results.map((r) => r.score));

    const plain = await dispatchToolCall({ action: "search", query: "retry backoff" }, ctx);
    const explained = await dispatchToolCall({ action: "search", query: "retry backoff", explain: true }, ctx);
    const recalled = await dispatchToolCall(
      { action: "recall", query: "retry backoff", explain: true, shared_budget: true, keep: 0.4 },
      ctx,
    );

    expect(plain.isError).toBeFalsy();
    expect(explained.isError).toBeFalsy();
    expect(recalled.isError).toBeFalsy();

    assertKeysMatchSchema(explained.structuredContent, SEARCH_OUTPUT_SCHEMA);
    assertKeysMatchSchema(recalled.structuredContent, SEARCH_OUTPUT_SCHEMA);

    const plainResults = (plain.structuredContent as any).results as any[];
    const explainedResults = (explained.structuredContent as any).results as any[];
    expect(explainedResults.map((r) => r.id)).toEqual(plainResults.map((r) => r.id));
    expect(plainResults[0].explain).toBeUndefined();
    expect(explainedResults[0].explain.signals.map((s: any) => s.factor)).toEqual([...EXPLAIN_SIGNAL_ORDER]);
    // Because MCP search records retrieval telemetry, verify exact score parity on a
    // second identical store in the assertion above AND verify explain sum here.
    expect(
      explainedResults[0].explain.signals_total + explainedResults[0].explain.adjustments_total,
    ).toBeCloseTo(explainedResults[0].score, 9);
  });

  test("golden snapshot: deterministic rendered breakdown for a fixed query and entry", () => {
    const goldenEntry = makeEntry({
      id: "m_207",
      title: "Retry policy",
      content: "Retry uses exponential backoff with jitter.",
      project: "musememory",
      status: "confirmed",
      source: "user",
      salience: 0.5,
      verification: { level: "user-confirmed" },
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
    });

    const [hit] = sortCandidates([goldenEntry], ["backoff", "retry"], FIXED_NOW, undefined, undefined, undefined, true);
    const rendered = formatHitExplain(hit!.explain!, 1);
    const expected = [
      "  #1 explain (additive, signals=1.700, adjustments=+0.000, score=1.700):",
      "    baseApplicability     w=1.00  s=1.000    +1.000  matched: backoff, retry",
      "    exactSymbolMatch      n/a                      +0.000  not applicable (no symbols indexed on entry)",
      "    graphOverlap          n/a                      +0.000  not applicable (no code anchor)",
      "    pathMatch             n/a                      +0.000  not applicable (no affected path or evidence source)",
      "    bm25Match             n/a                      +0.000  not applicable (no FTS5 candidate set supplied)",
      "    blastRadius           n/a                      +0.000  not applicable (no blast radius context)",
      "    statusPenalty         w=1.00  s=0.400    +0.400  status=confirmed",
      "    verificationBonus     w=1.00  s=0.100    +0.100  level=user-confirmed",
      "    salienceBonus         w=0.10  s=0.500    +0.050  salience=0.50",
      "    reinforcementBonus    n/a                      +0.000  not applicable (no reinforcement recorded)",
      "    dueBonus              n/a                      +0.000  not applicable (no valid due_at)",
      "    utilityBonus          n/a                      +0.000  not applicable (no recorded applications)",
      "    negativeWarningBonus  n/a                      +0.000  not applicable (not a negative memory)",
      "    timelessBoost         n/a                      +0.000  not applicable (not timeless or constraint)",
      "    recencyDecay          w=0.10  s=0.000    +0.000  age=10d (0x30d bucket), tie-breaker only (query asks nothing about time)",
      "    trustAdjustment       n/a                      +0.000  not applicable (no affected_paths)",
      "    veracityBonus         w=1.00  s=0.150    +0.150  class=user (weight=1)",
      "    frequencyScore        n/a                      +0.000  not applicable (no accesses or successful applications)",
      "    zeroMatchPenalty      n/a                      +0.000  not applicable (matched lexical or graph terms)",
      "    semanticMatch         n/a                      +0.000  not applicable (no semantic embedding score supplied)",
      "    intentBias            n/a                      +0.000  not applicable (no task intent supplied)",
      "    roiAdjustment         n/a                      +0.000  not applicable (no ROI telemetry adjustment)",
      "    sourceBonus           n/a                      +0.000  not applicable (no source channel tags)",
      "    accessBoost           n/a                      +0.000  not applicable to totalScore (used in effectiveScore only; value=0.0000)",
      "    recentAccessBoost     n/a                      +0.000  not applicable to totalScore (used in effectiveScore only; value=0.0000)",
      "    snippet: full (43 chars)",
      "    provenance: available (source=user)",
      "    why_retrieved: high_salience, lexical_overlap, user_veracity_boost, verified_memory",
    ];
    expect(rendered).toBe(expected.join("\n"));
  });
});
