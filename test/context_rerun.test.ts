import { describe, test, expect, afterEach } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore } from "../src/store.ts";
import { forgetOriginal } from "../src/context/originals.ts";
import { checkOrRecordRerun, recordRerunCompaction, rerunIndexPath } from "../src/context/rerun.ts";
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

describe("T-614: identical-rerun pointer", () => {
  test("reuses byte-identical output with whitespace-normalized command, isolates sessions, respects compaction/window/expiry/secrets", () => {
    const { memoryDir, store } = setupStore();
    const t0 = new Date("2026-12-21T14:32:00.000Z");
    const t1 = new Date("2026-12-21T14:40:00.000Z");
    const tExpired = new Date("2026-12-21T17:00:00.000Z");
    const output = "line 1\nline 2\nline 3\n";

    const first = checkOrRecordRerun(store, { session: "s1", command: "bun test  auth", output, now: t0 });
    expect(first.reused).toBe(false);
    expect(first.text).toBe(output);
    expect(first.handle).toBeTruthy();

    // Whitespace-only difference in same session → one-line pointer.
    const second = checkOrRecordRerun(store, { session: "s1", command: "bun   test auth", output, now: t1 });
    expect(second.reused).toBe(true);
    expect(second.text).toContain("14:32 UTC");
    expect(second.text).toContain(`memory_more(handle='${first.handle}')`);

    // Different session never matches.
    const otherSession = checkOrRecordRerun(store, { session: "s2", command: "bun test auth", output, now: t1 });
    expect(otherSession.reused).toBe(false);
    expect(otherSession.text).toBe(output);

    // Expired window returns normal output.
    const expired = checkOrRecordRerun(store, { session: "s1", command: "bun test auth", output, now: tExpired });
    expect(expired.reused).toBe(false);
    expect(expired.text).toBe(output);

    // Compaction invalidates pointer even inside window.
    recordRerunCompaction(store, "s1", new Date("2026-12-21T17:05:00.000Z"));
    const afterCompact = checkOrRecordRerun(store, {
      session: "s1",
      command: "bun test auth",
      output,
      now: new Date("2026-12-21T17:06:00.000Z"),
    });
    expect(afterCompact.reused).toBe(false);

    // Forgotten original invalidates pointer.
    forgetOriginal(store, afterCompact.handle!);
    const afterForget = checkOrRecordRerun(store, {
      session: "s1",
      command: "bun test auth",
      output,
      now: new Date("2026-12-21T17:07:00.000Z"),
    });
    expect(afterForget.reused).toBe(false);

    // Secret-bearing outputs are never recorded.
    const fakeSecret = ["sk", "proj", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("-");
    const secretLine = `${["API", "KEY"].join("_")}=${fakeSecret}`;
    const secretRes = checkOrRecordRerun(store, {
      session: "s1",
      command: "env dump",
      output: secretLine,
      now: new Date("2026-12-21T17:08:00.000Z"),
    });
    expect(secretRes.reused).toBe(false);
    expect(secretRes.handle).toBeNull();
    if (existsSync(rerunIndexPath(memoryDir))) {
      expect(readFileSync(rerunIndexPath(memoryDir), "utf8")).not.toContain("env dump");
    }
  });
});
