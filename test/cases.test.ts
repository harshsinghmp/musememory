import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, deleteEntry, get } from "../src/store.ts";
import { optimizeStore } from "../src/optimize.ts";
import {
  createCaseFile,
  exportCaseFile,
  listCaseFiles,
  transitionCaseStatus,
} from "../src/cases/files.ts";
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

describe("T-625: evidence case files", () => {
  test("keeps observations separate from conclusion, blocks delete/prune of linked entries, validates transitions, and redacts/strips exports", () => {
    const { store } = setupStore();
    const m1 = propose(store, {
      title: "expect(foo).toBe(bar) test noise",
      content: "token TTL test failed on CI runner",
      project: "p",
      type: "failure",
      confirmed: true,
      skipRetentionGate: true,
    });
    const fakeSecret = ["sk", "proj", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("-");

    const c = createCaseFile(store, {
      title: "Auth expiry regression",
      memoryIds: [m1.id, m1.id],
      observations: `${m1.id}: failed \x1b[31mwith ${fakeSecret}\x1b[0m`,
      conclusion: "CI clock skew caused expiry failure",
      unresolved: "Why only on CI?",
      status: "open",
    });
    expect(c.memory_ids).toEqual([m1.id]);

    // deleteEntry refuses linked memory.
    expect(() => deleteEntry(store, m1.id)).toThrow(/evidence case file/);
    expect(get(store, m1.id)).toBeTruthy();

    // optimize skips linked memory.
    optimizeStore(store, { dryRun: false });
    expect(get(store, m1.id)).toBeTruthy();

    // JSON and Markdown exports keep sections separate, redact secrets, and strip ANSI escapes.
    const jsonOut = JSON.parse(exportCaseFile(store, c.id, "json"));
    expect(jsonOut.observations).not.toBe(jsonOut.conclusion);
    expect(jsonOut.observations).not.toContain(fakeSecret);
    expect(jsonOut.observations).not.toContain("\x1b[");

    const mdOut = exportCaseFile(store, c.id, "markdown");
    expect(mdOut).toContain("## Observations (Evidence)");
    expect(mdOut).toContain("## Conclusion (Interpretation)");
    expect(mdOut).not.toContain(fakeSecret);
    expect(mdOut).not.toContain("\x1b[");

    // Status transitions validated.
    expect(transitionCaseStatus(store, c.id, "resolved").status).toBe("resolved");
    expect(transitionCaseStatus(store, c.id, "closed").status).toBe("closed");
    expect(() => transitionCaseStatus(store, c.id, "open")).toThrow(/invalid status transition/);
    expect(listCaseFiles(store, "closed").length).toBe(1);
  });
});
