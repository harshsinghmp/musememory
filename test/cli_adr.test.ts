import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { openStore, get } from "../src/store.ts";
import { ADR_STATUSES } from "../src/cli/adr.ts";
import { makeTempRoot, cleanup } from "./helpers.ts";

/**
 * Issue #443: `memory adr ...` was documented in two places and shipped in the
 * npm package's `muse-drift` skill, but `src/cli.ts` had no `adr` case, so every
 * example exited 2 with `unknown command`. These tests pin the implemented
 * surface: `list`, `create` and the `record` alias.
 *
 * Every invocation passes `--dir <temp root>`. The repository's own `.memory/`
 * is never opened, created or read: each test builds its own workspace under
 * `os.tmpdir()` and asserts the write landed there and nowhere else.
 */

interface RunResult {
  code: number;
  out: string;
  err: string;
}

describe("memory adr CLI (#443)", () => {
  let root: string;
  let memoryDir: string;

  beforeEach(() => {
    root = makeTempRoot();
    memoryDir = join(root, ".memory");
  });

  afterEach(() => {
    cleanup(root);
  });

  async function run(args: string[], dir = root): Promise<RunResult> {
    const logs: string[] = [];
    const errors: string[] = [];
    const realLog = console.log;
    const realError = console.error;
    console.log = (...parts: unknown[]) => logs.push(parts.map(String).join(" "));
    console.error = (...parts: unknown[]) => errors.push(parts.map(String).join(" "));
    let code: number;
    try {
      code = await main([...args, "--dir", dir]);
    } finally {
      console.log = realLog;
      console.error = realError;
    }
    return { code, out: logs.join("\n"), err: errors.join("\n") };
  }

  function store() {
    return openStore(memoryDir);
  }

  test("create records an adr entry through recordAdr and list shows it", async () => {
    const created = await run([
      "adr",
      "create",
      "--title",
      "Adopt Server-Sent Events",
      "--context",
      "Polling adds latency and database load",
      "--decision",
      "Stream memory mutations over SSE at /events",
      "--consequences",
      "+Real-time mutations\n- Long-lived connections must be tracked",
    ]);

    expect(created.code).toBe(0);
    const id = created.out.match(/m_[\w]+_adr_1/)?.[0];
    expect(id).toBeDefined();
    expect(created.out).toContain(`recorded ${id}`);

    const entry = get(store(), id!);
    expect(entry).not.toBeNull();
    expect(entry!.type).toBe("adr");
    expect(entry!.title).toBe("ADR-1: Adopt Server-Sent Events");
    expect(entry!.adr?.adr_number).toBe(1);
    expect(entry!.adr?.status).toBe("accepted");
    expect(entry!.content).toContain("## Decision");
    expect(entry!.content).toContain("Stream memory mutations over SSE at /events");
    expect(entry!.content).toContain("Real-time mutations");
    expect(entry!.content).toContain("Long-lived connections must be tracked");

    const listed = await run(["adr", "list"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(id!);
    expect(listed.out).toContain("ADR-1");
    expect(listed.out).toContain("accepted");
    expect(listed.out).toContain("Adopt Server-Sent Events");
  });

  test("record is an alias of create", async () => {
    const recorded = await run([
      "adr",
      "record",
      "--title",
      "Use SQLite WAL",
      "--context",
      "Zero-daemon constraint",
      "--decision",
      "All writes go through SQLite WAL",
      "--consequences",
      "Concurrent multi-process reads",
    ]);

    expect(recorded.code).toBe(0);
    const id = recorded.out.match(/m_[\w]+_adr_1/)?.[0];
    expect(id).toBeDefined();

    const entry = get(store(), id!);
    expect(entry!.type).toBe("adr");
    expect(entry!.title).toBe("ADR-1: Use SQLite WAL");

    const listed = await run(["adr", "list"]);
    expect(listed.out).toContain("Use SQLite WAL");
  });

  test("--status filters the list and accepts every ADR status", async () => {
    await run([
      "adr",
      "create",
      "--title",
      "Accepted Standard",
      "--context",
      "ctx",
      "--decision",
      "decided",
      "--consequences",
      "fine",
      "--status",
      "accepted",
    ]);
    await run([
      "adr",
      "create",
      "--title",
      "Proposed Draft",
      "--context",
      "ctx",
      "--decision",
      "maybe",
      "--consequences",
      "unknown",
      "--status",
      "proposed",
    ]);

    const proposed = await run(["adr", "list", "--status", "proposed"]);
    expect(proposed.code).toBe(0);
    expect(proposed.out).toContain("Proposed Draft");
    expect(proposed.out).not.toContain("Accepted Standard");

    const accepted = await run(["adr", "list", "--status", "accepted"]);
    expect(accepted.code).toBe(0);
    expect(accepted.out).toContain("Accepted Standard");
    expect(accepted.out).not.toContain("Proposed Draft");

    // Case-insensitive, and every advertised value is a real filter.
    const upper = await run(["adr", "list", "--status", "PROPOSED"]);
    expect(upper.code).toBe(0);
    expect(upper.out).toContain("Proposed Draft");

    for (const status of ADR_STATUSES) {
      const result = await run(["adr", "list", "--status", status]);
      expect(result.code).toBe(0);
      expect(result.err).not.toContain("invalid --status");
    }
  });

  test("an unknown --status exits non-zero and names the valid values", async () => {
    const listed = await run(["adr", "list", "--status", "bogus"]);
    expect(listed.code).not.toBe(0);
    for (const status of ADR_STATUSES) expect(listed.err).toContain(status);

    const created = await run([
      "adr",
      "create",
      "--title",
      "Bad Status",
      "--context",
      "ctx",
      "--decision",
      "decided",
      "--consequences",
      "fine",
      "--status",
      "bogus",
    ]);
    expect(created.code).not.toBe(0);
    expect(created.err).toContain("invalid --status");
  });

  test("--json output parses for both list and create", async () => {
    const created = await run([
      "adr",
      "create",
      "--title",
      "JSON ADR",
      "--context",
      "ctx",
      "--decision",
      "decided",
      "--consequences",
      "fine",
      "--status",
      "proposed",
      "--json",
    ]);
    expect(created.code).toBe(0);
    const createdJson = JSON.parse(created.out);
    expect(createdJson.id).toMatch(/^m_.*_adr_1$/);
    expect(createdJson.adr_number).toBe(1);
    expect(createdJson.status).toBe("proposed");
    expect(createdJson.title).toBe("ADR-1: JSON ADR");

    const listed = await run(["adr", "list", "--json"]);
    expect(listed.code).toBe(0);
    const listedJson = JSON.parse(listed.out);
    expect(listedJson.total).toBe(1);
    expect(listedJson.adrs[0]).toEqual({
      id: createdJson.id,
      number: "ADR-1",
      status: "proposed",
      title: "ADR-1: JSON ADR",
    });
  });

  test("an empty store prints a clear no-ADRs line and exits 0", async () => {
    const listed = await run(["adr", "list"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("No ADRs");
    expect(listed.err).toBe("");

    const asJson = await run(["adr", "list", "--json"]);
    expect(asJson.code).toBe(0);
    expect(JSON.parse(asJson.out)).toEqual({ total: 0, adrs: [] });
  });

  test("a missing required flag exits non-zero with usage, not a stack trace", async () => {
    const result = await run(["adr", "create", "--title", "Only a title"]);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("requires");
    expect(result.err).toContain("--decision");
    expect(result.err).toContain("Usage:");
    // A thrown error would print a stack frame into stderr.
    expect(result.err).not.toMatch(/^\s+at\s/m);
  });

  test("--number and --supersedes (ADR number form) are honoured", async () => {
    const first = await run([
      "adr",
      "create",
      "--title",
      "Original Decision",
      "--context",
      "ctx",
      "--decision",
      "v1",
      "--consequences",
      "shipped",
    ]);
    expect(first.code).toBe(0);
    const firstId = first.out.match(/m_[\w]+_adr_1/)![0];

    const second = await run([
      "adr",
      "create",
      "--title",
      "Replacement Decision",
      "--context",
      "ctx",
      "--decision",
      "v2",
      "--consequences",
      "supersedes v1",
      "--number",
      "7",
      "--supersedes",
      "ADR-1",
    ]);
    expect(second.code).toBe(0);
    expect(second.out).toContain("ADR-7");

    const newId = second.out.match(/m_[\w]+_adr_7/)![0];
    const oldEntry = get(store(), firstId);
    expect(oldEntry!.adr?.status).toBe("superseded");
    expect(oldEntry!.superseded_by).toBe(newId);

    const listed = await run(["adr", "list"]);
    expect(listed.out).toContain("ADR-1");
    expect(listed.out).toContain("ADR-7");
    expect(listed.out).toContain("superseded");
  });

  test("--supersedes pointing at a missing ADR fails loudly", async () => {
    const result = await run([
      "adr",
      "create",
      "--title",
      "Orphan",
      "--context",
      "ctx",
      "--decision",
      "decided",
      "--consequences",
      "fine",
      "--supersedes",
      "ADR-99",
    ]);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("ADR-99");
  });

  test("the store is written under the resolved temp root only", async () => {
    const sibling = makeTempRoot();
    try {
      const created = await run([
        "adr",
        "create",
        "--title",
        "Scoped Write",
        "--context",
        "ctx",
        "--decision",
        "decided",
        "--consequences",
        "fine",
      ]);
      expect(created.code).toBe(0);

      expect(existsSync(memoryDir)).toBe(true);
      expect(existsSync(join(sibling, ".memory"))).toBe(false);
      expect(get(openStore(memoryDir), created.out.match(/m_[\w]+_adr_1/)![0])!.title).toBe(
        "ADR-1: Scoped Write",
      );
    } finally {
      cleanup(sibling);
    }
  });
});
