import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as yaml from "js-yaml";
import * as facade from "../src/store.ts";
import * as lifecycle from "../src/store/lifecycle.ts";
import * as mirror from "../src/store/mirror.ts";
import * as queryCache from "../src/store/query-cache.ts";
import * as proposeModule from "../src/store/propose.ts";
import { makeTempRoot, cleanup } from "./helpers.ts";

const STORE_TS = new URL("../src/store.ts", import.meta.url);
const SPLIT_MODULES = ["lifecycle", "mirror", "query-cache", "propose", "kernel"] as const;
const moduleUrl = (name: string) => new URL(`../src/store/${name}.ts`, import.meta.url);

/**
 * The public surface of `src/store.ts` as of the split (#506). The split may move a
 * symbol, never drop or rename one: every name here must still resolve on the facade.
 */
const FACADE_EXPORTS = [
  "CircuitBreaker", "FTS_MAX_QUERY_CHARS", "FTS_MAX_QUERY_TERMS", "IdempotencyConflictError",
  "StoreLockError", "VERACITY_RANK_WEIGHTS", "acquireStoreLock", "addConstraint",
  "applyExpiryPolicy", "buildAbstractSidecar", "calculateRoiScore", "calculateUsageRate",
  "change", "checkFtsParity", "claimOutboxBatch", "closeOutValidity", "closeStore",
  "computeConflictsChecksum", "computeRecallUsageRecord", "computeRoiScoreMultiplier", "confirm",
  "correct", "countMemories", "deleteEntry", "deriveTrustTier", "detectConflict",
  "drainWriteWorkers", "end", "enqueueOutbox", "ensureAbstractSidecar", "ensureDraftTitle",
  "evaluateExpiryPolicy", "evaluateScopedAlignment", "evaluateScopedInvalidation", "expireEntry",
  "extractEntryText", "extractFactTriples", "fileForId", "flagConflict", "forget",
  "generateL0Abstract", "generateL1Abstract", "get", "getConflict", "getConflictDedupKey",
  "getFactProvenance", "getOutboxEntry", "getSidecarStaleness", "getStorageLayout",
  "getStoreCircuitBreaker", "getVeracityWeight", "harvestMemories", "initiateFederationHandshake",
  "isDraftMemory", "isSuperseded", "isTombstoned", "joinRecallUsageTelemetry", "link", "list",
  "listAbstractSidecars", "listConflicts", "listFactProvenance", "listForProject", "listOutbox",
  "loadAbstractSidecar", "loadAbstractSidecarFromDb", "loadExpiryPolicyYaml", "makeId",
  "markExpired", "markOutboxFailed", "markOutboxHeld", "markOutboxSent", "markStale",
  "markSuperseded", "noteAccess", "nowIso", "openStore", "parseExpiryPolicyYaml",
  "preflightFtsQuery", "processFederationHandshake", "processOutbox", "promoteDraft", "propose",
  "recordAccess", "recordConflict", "recordFactProvenance", "recoverStaleLocks",
  "refreshSidecarsRatioBatched", "registerWriteWorker", "reject", "releaseStoreLock",
  "repairFtsIndex", "replayFromAudit", "resetStoreDirtyState", "resolveConflict",
  "resolveDbFilename", "resolveVeracityClass", "restoreEntry", "revert", "save",
  "saveAbstractSidecar", "saveAbstractSidecarToDb", "searchMemories", "slugifyId",
  "stripDraftTitle", "supersede", "sweepExpiredEntries", "walkLineageBfs", "withStoreLock",
];

/** Every `import ... from "<specifier>"` in a module source. */
function importsOf(source: string): { clause: string; typeOnly: boolean; specifier: string }[] {
  const out: { clause: string; typeOnly: boolean; specifier: string }[] = [];
  const re = /import\s+(type\s+)?([\s\S]*?)from\s+"([^"]+)";/g;
  for (const m of source.matchAll(re)) {
    out.push({ clause: m[2], typeOnly: Boolean(m[1]), specifier: m[3] });
  }
  return out;
}

describe("#506 store split: facade contract", () => {
  test("every pre-split export still resolves on src/store.ts", () => {
    for (const name of FACADE_EXPORTS) {
      expect(Object.prototype.hasOwnProperty.call(facade, name)).toBe(true);
      expect((facade as Record<string, unknown>)[name]).not.toBeUndefined();
    }
    // nothing silently dropped: the runtime surface is exactly the snapshot + none missing
    expect(Object.keys(facade).sort()).toEqual([...FACADE_EXPORTS].sort());
  });

  test("moved symbols are the same bindings, not copies", () => {
    expect(facade.reject).toBe(lifecycle.reject);
    expect(facade.deleteEntry).toBe(lifecycle.deleteEntry);
    expect(facade.restoreEntry).toBe(lifecycle.restoreEntry);
    expect(facade.replayFromAudit).toBe(lifecycle.replayFromAudit);
    expect(facade.noteAccess).toBe(queryCache.noteAccess);
    expect(facade.resetStoreDirtyState).toBe(queryCache.resetStoreDirtyState);
    expect(facade.fileForId).toBe(mirror.fileForId);
    expect(facade.slugifyId).toBe(mirror.slugifyId);
    expect(facade.propose).toBe(proposeModule.propose);
    expect(facade.harvestMemories).toBe(proposeModule.harvestMemories);
    expect(facade.makeId).toBe(proposeModule.makeId);
    expect(facade.deriveTrustTier).toBe(proposeModule.deriveTrustTier);
    expect(facade.IdempotencyConflictError).toBe(proposeModule.IdempotencyConflictError);
    // and the primitives the split modules borrow stayed in the facade
    for (const name of ["get", "save", "isTombstoned", "nowIso", "closeOutValidity", "extractEntryText"]) {
      expect(typeof (facade as Record<string, unknown>)[name]).toBe("function");
    }
  });

  test("re-exported behaviour is unchanged", () => {
    expect(facade.slugifyId("User Auth API")).toBe("userauthapi");
    expect(facade.slugifyId("---")).toBe("entry");
    expect(facade.deriveTrustTier("web")).toBe("untrusted");
    expect(facade.deriveTrustTier("user")).toBe("trusted");
    expect(facade.deriveTrustTier("agent")).toBe("candidate");
    expect(facade.makeId("Some Title!")).toMatch(/^m_[0-9]+_[a-z0-9_-]+$/);
    expect(Object.getPrototypeOf(facade.IdempotencyConflictError.prototype)).toBe(Error.prototype);
  });
});

describe("#506 store split: module boundaries", () => {
  test("no split module imports the facade at runtime (types only, so no cycle)", () => {
    for (const name of SPLIT_MODULES) {
      const source = readFileSync(moduleUrl(name), "utf8");
      for (const imp of importsOf(source)) {
        if (imp.specifier === "../store.ts") {
          expect({ module: name, typeOnly: imp.typeOnly }).toEqual({ module: name, typeOnly: true });
        }
      }
    }
  });

  test("the split modules do not import each other in a cycle", () => {
    const edges = new Map<string, string[]>();
    for (const name of SPLIT_MODULES) {
      const source = readFileSync(moduleUrl(name), "utf8");
      const deps: string[] = [];
      for (const imp of importsOf(source)) {
        const match = /^\.\/([a-z-]+)\.ts$/.exec(imp.specifier);
        if (match && (SPLIT_MODULES as readonly string[]).includes(match[1])) deps.push(match[1]);
      }
      edges.set(name, deps);
    }

    const state = new Map<string, "visiting" | "done">();
    const cycles: string[] = [];
    const visit = (node: string, path: string[]) => {
      if (state.get(node) === "visiting") {
        cycles.push([...path, node].join(" -> "));
        return;
      }
      if (state.get(node) === "done") return;
      state.set(node, "visiting");
      for (const dep of edges.get(node) ?? []) visit(dep, [...path, node]);
      state.set(node, "done");
    };
    for (const name of SPLIT_MODULES) visit(name, []);

    expect(cycles).toEqual([]);
    // the one dependency that is expected: lifecycle reuses the mirror's path mapping
    expect(edges.get("lifecycle")).toContain("mirror");
  });
});

describe("#506 store split: size and behaviour", () => {
  test("store.ts is materially smaller and the moved code lives in modules", () => {
    const facadeLines = readFileSync(STORE_TS, "utf8").split("\n").length;
    expect(facadeLines).toBeLessThan(2400);
    for (const name of ["lifecycle", "mirror", "query-cache", "propose"] as const) {
      const lines = readFileSync(moduleUrl(name), "utf8").split("\n").length;
      expect(lines).toBeGreaterThan(20);
    }
  });

  test("lifecycle round-trip (propose -> delete -> restore) and a YAML mirror read still work", async () => {
    const root = makeTempRoot();
    const memoryDir = join(root, ".memory");
    const store = facade.openStore(memoryDir, { skipSyncConstraints: true, skipAutoWiki: true });
    try {
      const entry = facade.propose(store, {
        title: "Store split lifecycle",
        content: "propose/delete/restore must survive the #506 split unchanged",
        project: "store-split",
        type: "architecture",
        confirmed: true,
      });

      // the mirror is written by save() -> mirror.writeYamlMirrorEntry, read back by getFromYaml
      const mirrored = mirror.getFromYaml(store, entry.id);
      expect(mirrored).not.toBeNull();
      expect(mirrored!.id).toBe(entry.id);
      expect(mirrored!.title).toBe("Store split lifecycle");
      expect(mirrored!.content).toBe(entry.content);
      const onDisk = yaml.load(readFileSync(facade.fileForId(store, entry.id), "utf8")) as Record<string, unknown>;
      expect(onDisk.id).toBe(entry.id);

      expect(facade.deleteEntry(store, entry.id, "split test")).toBe(true);
      expect(facade.get(store, entry.id)).toBeNull();
      expect(facade.isTombstoned(store, entry.id)).toBe(true);

      const restored = facade.restoreEntry(store, entry.id);
      expect(restored.ok).toBe(true);
      expect(facade.isTombstoned(store, entry.id)).toBe(false);
      expect(facade.get(store, entry.id)!.id).toBe(entry.id);
      expect(facade.list(store, { project: "store-split" }).map((e) => e.id)).toContain(entry.id);
    } finally {
      await facade.closeStore(store);
      cleanup(root);
    }
  });
});
