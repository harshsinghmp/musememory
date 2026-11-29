/**
 * #501 — CURRENT.md and USER.md are different contracts.
 *
 * CURRENT.md is the project flow/status document: its constraint block is
 * append-like, so two agents that both read and then write must both survive
 * (union under the store lock). Its status sections are last-writer by design.
 *
 * USER.md is the user's style and project preferences: a whole document. Two
 * people's preferences merged would invent a profile nobody wrote, so a
 * concurrent replacement is detected (raw-bytes sha256) and refused.
 *
 * Every test runs in its own temp dir — nothing here touches `.memory/`.
 */
import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore, propose, markStale } from "../src/store.ts";
import {
  currentFilePath,
  parseCurrentFile,
  writeCurrentFile,
  syncConstraints,
  updateSessionHandoff,
} from "../src/governor.ts";
import { getUserProfileHash, setUserProfile, userFilePath, UserProfileConflictError } from "../src/user.ts";
import { acquireStoreLock, releaseStoreLock, StoreLockError } from "../src/lock.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "current-user-concurrency-"));
}

function discard(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

const AGENT_A = "agent A: never read or modify .memory/** in tests";
const AGENT_B = "agent B: never push to main or dev";

describe("CURRENT.md — constraint union under the store lock", () => {
  test("two agents that both read first, then write different constraints, keep both", () => {
    const dir = tempDir();
    try {
      writeCurrentFile(dir, { constraints: ["base: bun + TypeScript only"], handoff: null });

      // Both agents read BEFORE either writes — the lost-update window.
      const agentA = parseCurrentFile(dir);
      const agentB = parseCurrentFile(dir);

      agentA.constraints.push(AGENT_A);
      writeCurrentFile(dir, agentA);

      // agentB's snapshot predates agentA's write. A last-writer write here
      // would silently drop AGENT_A; the union keeps it.
      agentB.constraints.push(AGENT_B);
      writeCurrentFile(dir, agentB);

      const after = parseCurrentFile(dir);
      expect(after.constraints).toContain(AGENT_A);
      expect(after.constraints).toContain(AGENT_B);
      expect(after.constraints).toContain("base: bun + TypeScript only");
      // On-disk order first, then the new incoming line.
      expect(after.constraints.indexOf(AGENT_A)).toBeLessThan(after.constraints.indexOf(AGENT_B));
    } finally {
      discard(dir);
    }
  });

  test("the re-read happens inside the lock: a stale full-document write still keeps the on-disk line", () => {
    const dir = tempDir();
    try {
      writeCurrentFile(dir, { constraints: ["rule read before the lock"], handoff: null });

      // Deliberately stale snapshot: a writer that only knows about its own line.
      writeCurrentFile(dir, { constraints: ["rule added by the other process"], handoff: null });

      const after = parseCurrentFile(dir);
      expect(after.constraints).toEqual(["rule read before the lock", "rule added by the other process"]);
    } finally {
      discard(dir);
    }
  });

  test("duplicate constraints are not duplicated (trimmed equality)", () => {
    const dir = tempDir();
    try {
      writeCurrentFile(dir, { constraints: ["one shared rule"], handoff: null });
      writeCurrentFile(dir, { constraints: ["one shared rule"], handoff: null });
      writeCurrentFile(dir, { constraints: ["  one shared rule  "], handoff: null });
      writeCurrentFile(dir, { constraints: ["one shared rule", "one shared rule"], handoff: null });

      const lines = parseCurrentFile(dir).constraints.filter((c) => c === "one shared rule");
      expect(lines).toHaveLength(1);
      expect(parseCurrentFile(dir).constraints).toHaveLength(1);
    } finally {
      discard(dir);
    }
  });

  test("the status sections stay last-writer by design", () => {
    const dir = tempDir();
    try {
      updateSessionHandoff(dir, { status: "IN-PROGRESS", agent: "agent-a", task: "first task" });
      updateSessionHandoff(dir, { status: "IN-PROGRESS", agent: "agent-b", task: "second task" });

      const after = parseCurrentFile(dir);
      expect(after.handoff?.task).toBe("second task");
      expect(after.handoff?.agent).toBe("agent-b");
      // Union is scoped to constraints only.
      expect(parseCurrentFile(dir).constraints).toHaveLength(0);
    } finally {
      discard(dir);
    }
  });

  test("writeCurrentFile goes through the store lock (and breaks a dead holder's lock)", () => {
    // A blocking-lock assertion would cost the shared 5s timeout, so this
    // pins the same contract from the other side: a lock left by a dead
    // process is the lock manager's to break, and the write still lands.
    const dir = tempDir();
    try {
      writeFileSync(
        join(dir, ".lock"),
        JSON.stringify({ pid: 999_999_999, hostname: "gone", timestamp: new Date().toISOString(), nonce: "dead" }),
        "utf8",
      );

      writeCurrentFile(dir, { constraints: ["written after the dead lock"], handoff: null });

      expect(parseCurrentFile(dir).constraints).toEqual(["written after the dead lock"]);
      expect(existsSync(join(dir, ".lock"))).toBe(false);
    } finally {
      discard(dir);
    }
  });
});

describe("CURRENT.md — pruning overwrites, never unions", () => {
  test("syncConstraints removes an inactive constraint and the union does not resurrect it", () => {
    const dir = tempDir();
    try {
      const store = openStore(dir);
      const entry = propose(store, {
        title: "TLS policy",
        content: "All inbound traffic must use TLS 1.2 minimum",
        project: "ingress",
        type: "constraint",
        confirmed: true,
      });

      // Sanity: the active constraint memory reached CURRENT.md.
      expect(parseCurrentFile(dir).constraints.some((c) => c.includes("TLS 1.2 minimum"))).toBe(true);

      // Retire the memory. Its line is still on disk when the next prune runs —
      // a unioning write would append it straight back.
      markStale(store, entry.id);

      const afterPrune = syncConstraints(dir, store);
      expect(afterPrune.some((c) => c.includes("TLS 1.2 minimum"))).toBe(false);

      const onDisk = parseCurrentFile(dir).constraints;
      expect(onDisk.some((c) => c.includes("TLS 1.2 minimum"))).toBe(false);
      expect(readFileSync(currentFilePath(dir), "utf8")).not.toContain("TLS 1.2 minimum");

      // A second prune re-reads the pruned file and stays pruned.
      const secondPrune = syncConstraints(dir, store);
      expect(secondPrune.some((c) => c.includes("TLS 1.2 minimum"))).toBe(false);
    } finally {
      discard(dir);
    }
  });
});

describe("USER.md — hash-guarded whole-document replacement", () => {
  test("getUserProfileHash is the raw-bytes sha256, and null when there is no file", () => {
    const dir = tempDir();
    try {
      expect(getUserProfileHash(dir)).toBeNull();

      setUserProfile(dir, "# Profile\n- Prefers terse answers");
      const hash = getUserProfileHash(dir);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
      expect(hash).toBe(getUserProfileHash(dir)); // stable

      // Raw bytes, not a normalised digest: trailing whitespace is a change.
      writeFileSync(userFilePath(dir), "# Profile\n- Prefers terse answers   \n", "utf8");
      expect(getUserProfileHash(dir)).not.toBe(hash);
    } finally {
      discard(dir);
    }
  });

  test("a stale expectedHash throws UserProfileConflictError and leaves the file byte-identical", () => {
    const dir = tempDir();
    try {
      setUserProfile(dir, "# Profile\n- Prefers terse answers");
      const staleHash = getUserProfileHash(dir)!;

      // Another writer replaces the document after we read our hash.
      setUserProfile(dir, "# Profile\n- Prefers long explanations", { expectedHash: staleHash });
      const replacedBytes = readFileSync(userFilePath(dir));

      let thrown: unknown;
      try {
        setUserProfile(dir, "# Profile\n- some merged nonsense", { expectedHash: staleHash });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(UserProfileConflictError);
      const conflict = thrown as UserProfileConflictError;
      expect(conflict.name).toBe("UserProfileConflictError");
      expect(conflict.expectedHash).toBe(staleHash);
      expect(conflict.actualHash).toBe(getUserProfileHash(dir)!);
      expect(conflict.message).toContain("re-read");
      expect(conflict.message).toContain("--force");

      // Refused means untouched — not partially written.
      expect(readFileSync(userFilePath(dir)).equals(replacedBytes)).toBe(true);
    } finally {
      discard(dir);
    }
  });

  test("a matching expectedHash writes; force overrides a stale one", () => {
    const dir = tempDir();
    try {
      setUserProfile(dir, "v1");
      const hashAtRead = getUserProfileHash(dir)!;

      setUserProfile(dir, "v2", { expectedHash: hashAtRead });
      expect(readFileSync(userFilePath(dir), "utf8")).toBe("v2\n");

      const staleHash = hashAtRead;
      // Without force this would be a conflict; force is the explicit overwrite.
      setUserProfile(dir, "v3", { expectedHash: staleHash, force: true });
      expect(readFileSync(userFilePath(dir), "utf8")).toBe("v3\n");
    } finally {
      discard(dir);
    }
  });

  test("a missing expectedHash stays a blind set (the historical behaviour)", () => {
    const dir = tempDir();
    try {
      setUserProfile(dir, "first profile");
      setUserProfile(dir, "second profile");
      expect(readFileSync(userFilePath(dir), "utf8")).toBe("second profile\n");

      // No file yet: an expectedHash has nothing to conflict with.
      const fresh = tempDir();
      try {
        setUserProfile(fresh, "created with an expectation", { expectedHash: "0".repeat(64) });
        expect(readFileSync(userFilePath(fresh), "utf8")).toBe("created with an expectation\n");
      } finally {
        discard(fresh);
      }
    } finally {
      discard(dir);
    }
  });

  test("setUserProfile runs under the store lock: a held lock fails loud, release lets it through", () => {
    const dir = tempDir();
    try {
      setUserProfile(dir, "initial profile");
      const handle = acquireStoreLock(dir, { timeoutMs: 500 });

      let thrown: unknown;
      try {
        setUserProfile(dir, "blocked profile", { lockTimeoutMs: 50 });
      } catch (err) {
        thrown = err;
      } finally {
        releaseStoreLock(handle);
      }

      expect(thrown).toBeInstanceOf(StoreLockError);
      // Nothing was written while the lock was held.
      expect(readFileSync(userFilePath(dir), "utf8")).toBe("initial profile\n");

      setUserProfile(dir, "after release");
      expect(readFileSync(userFilePath(dir), "utf8")).toBe("after release\n");
    } finally {
      discard(dir);
    }
  });
});
