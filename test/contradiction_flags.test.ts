import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, get } from "../src/store.ts";
import {
  HEURISTIC_LIMIT_NOTE,
  flagContradictionPair,
  listContradictionFlags,
  reviewContradictionFlag,
} from "../src/quality/contradiction_flags.ts";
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

describe("T-619: contradiction review flags", () => {
  test("is order-independent, never mutates memory rows, labels heuristic limits, and confirm/reject are idempotent", () => {
    const { store } = setupStore();
    const a = propose(store, {
      title: "Proxy timeout setting",
      content: "The proxy timeout is 30 seconds for upstream calls.",
      project: "p",
      type: "architecture",
      confirmed: true,
    });
    const b = propose(store, {
      title: "No proxy timeout",
      content: "Never configure a proxy timeout on upstream calls.",
      project: "p",
      type: "constraint",
      confirmed: true,
    });

    const first = flagContradictionPair(store, a.id, b.id);
    const reversed = flagContradictionPair(store, b.id, a.id);
    expect(first.created).toBe(true);
    expect(reversed.created).toBe(false);
    expect(reversed.flag.id).toBe(first.flag.id);
    expect(reversed.flag.id_a).toBe(first.flag.id_a);
    expect(reversed.flag.id_b).toBe(first.flag.id_b);
    expect(first.flag.status).toBe("pending");
    expect(first.flag.reason).toContain("heuristic");
    expect(first.note).toBe(HEURISTIC_LIMIT_NOTE);

    // Neither memory row is mutated.
    expect(get(store, a.id)!.status).toBe("confirmed");
    expect(get(store, b.id)!.status).toBe("confirmed");

    // Confirm is idempotent and records a conflict row.
    const c1 = reviewContradictionFlag(store, first.flag.id, "confirmed");
    const c2 = reviewContradictionFlag(store, first.flag.id, "confirmed");
    expect(c1.status).toBe("confirmed");
    expect(c2.reviewed_at).toBe(c1.reviewed_at);
    expect(get(store, a.id)!.status).toBe("confirmed");
    expect(get(store, b.id)!.status).toBe("confirmed");
    const conflictCount = store.db!
      .query<{ n: number }>(`SELECT count(*) AS n FROM conflicts WHERE id = ?`)
      .get([`conf_flag_${first.flag.id}`])?.n;
    expect(conflictCount).toBe(1);

    // Reject is idempotent too.
    const r1 = reviewContradictionFlag(store, first.flag.id, "rejected");
    const r2 = reviewContradictionFlag(store, first.flag.id, "rejected");
    expect(r1.status).toBe("rejected");
    expect(r2.reviewed_at).toBe(r1.reviewed_at);
    expect(listContradictionFlags(store, "rejected").length).toBe(1);
  });
});
