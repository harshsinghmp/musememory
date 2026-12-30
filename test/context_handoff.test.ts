import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, type Store } from "../src/store.ts";
import { generateSessionHandoff } from "../src/compaction/engine.ts";
import { recoverOriginal } from "../src/context/recover.ts";
import { listOriginals } from "../src/context/originals.ts";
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

const INVARIANTS = {
  highLevelGoal: "Ship recoverable compaction handoff",
  currentArchitecture: "Local-first SQLite store with content-addressed originals",
  completedTasks: ["Added context_originals table"],
  openTasks: ["Verify handoff recovery"],
  nextConcreteTask: "Recover an omitted detail by handle",
};

describe("T-608: recoverable compaction handoff", () => {
  test("handoff lists recoverable handles and keeps its required invariants", () => {
    const { root, memoryDir } = tempStore();
    cleanups.push(root);
    const result = generateSessionHandoff(memoryDir, INVARIANTS, {
      agent: "Muse",
      sessionId: "sess_608",
      project: "musememory",
      recoverable: [
        { label: "Full pre-compaction transcript", handle: "0f3a9c21b7e4d658", tool: "memory_more" },
        { label: "Failing test output", handle: "77bd0e1a9c4f2b30", about: "auth_expiry" },
      ],
    });
    const content = readFileSync(result.currentMdPath, "utf8");
    expect(content).toContain("## 🎯 2. High-Level Goal");
    expect(content).toContain("## 🏗️ 3. Current Architecture & Data Flow");
    expect(content).toContain("## ✅ 4. Implemented & Done");
    expect(content).toContain("## ⏳ 5. Explicitly Not Done Yet");
    expect(content).toContain("## 🚀 6. Next Concrete Task");
    expect(content).toContain("## 📜 8. Interruption-Proof Checkpoint & Session Handoff");
    expect(content).toContain("## Recoverable context");
    expect(content).toContain("Full pre-compaction transcript: memory_more(handle='0f3a9c21b7e4d658')");
    expect(content).toContain(
      "Failing test output: memory_more(handle='77bd0e1a9c4f2b30', about='auth_expiry')",
    );
  });

  test("validation still rejects empty required fields", () => {
    const { root, memoryDir } = tempStore();
    cleanups.push(root);
    expect(() =>
      generateSessionHandoff(memoryDir, { ...INVARIANTS, highLevelGoal: "" }),
    ).toThrow(/Compaction checkpoint violation|highLevelGoal|High-level goal/i);
    expect(() =>
      generateSessionHandoff(memoryDir, { ...INVARIANTS, completedTasks: [], openTasks: [] }),
    ).toThrow();
  });

  test("MCP handoff stores pre-compaction context and tool results, and a detail omitted from the summary is recoverable", async () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const omittedDetail = "unique-omitted-detail: worker pid 4242 hit EAGAIN";
    const preCompaction = [
      "User: investigate the flaky worker",
      "Assistant: checking logs",
      omittedDetail,
      "User: also verify the retry window",
      "Assistant: retry window is 30 seconds",
    ].join("\n");
    const toolOutput = "FAIL auth_expiry\n" + "x".repeat(300 * 1024);
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const ctx = {
      name: "memory_state_write",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    const res = await dispatchToolCall(
      {
        action: "handoff",
        ...{
          high_level_goal: INVARIANTS.highLevelGoal,
          current_architecture: INVARIANTS.currentArchitecture,
          completed_tasks: INVARIANTS.completedTasks,
          open_tasks: INVARIANTS.openTasks,
          next_concrete_task: INVARIANTS.nextConcreteTask,
        },
        pre_compaction_context: preCompaction,
        tool_results: [{ label: "Failing test output", text: toolOutput }],
      },
      ctx,
    );
    expect(res.isError).toBeFalsy();
    const result = JSON.parse(res.content[0]!.text);
    const content: string = result.markdownContent;
    expect(content).toContain("## Recoverable context");
    expect(content).toContain("- Full pre-compaction context: memory_more(handle='");
    expect(content).toContain("- Failing test output: memory_more(handle='");

    const matches = [...content.matchAll(/memory_more\(handle='([0-9a-f]{16})'\)/g)].map((m) => m[1]!);
    expect(matches.length).toBe(2);
    const found = matches
      .map((handle) => recoverOriginal(store, { handle, grep: "unique-omitted-detail" }))
      .find((r) => r.ok && r.text.includes("unique-omitted-detail"));
    expect(found).toBeDefined();
    expect(found!.text).toContain("worker pid 4242 hit EAGAIN");

    const toolHandle = matches[1]!;
    const toolRecovered = recoverOriginal(store, { handle: toolHandle, grep: "FAIL auth_expiry" });
    expect(toolRecovered.ok).toBe(true);
    expect(toolRecovered.text).toContain("FAIL auth_expiry");
    // The oversized result spilled to a file, not the DB column.
    const spilledRow = store.db!
      .query<{ content_path: string | null; content: string | null; bytes: number }>(
        "SELECT content_path, content, bytes FROM context_originals WHERE handle = ?",
      )
      .get([toolHandle])!;
    expect(spilledRow.bytes).toBeGreaterThan(256 * 1024);
    expect(spilledRow.content_path).toBeTruthy();
    expect(spilledRow.content).toBeNull();
  });

  test("a secret-bearing payload is not stored and the handoff says so", async () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const secretText = "deploy log\ntoken=ghp_123456789012345678901234567890123456";
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const ctx = {
      name: "memory_state_write",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    const res = await dispatchToolCall(
      {
        action: "handoff",
        high_level_goal: INVARIANTS.highLevelGoal,
        current_architecture: INVARIANTS.currentArchitecture,
        completed_tasks: INVARIANTS.completedTasks,
        open_tasks: INVARIANTS.openTasks,
        next_concrete_task: INVARIANTS.nextConcreteTask,
        tool_results: [{ label: "Env dump", text: secretText }],
      },
      ctx,
    );
    expect(res.isError).toBeFalsy();
    const result = JSON.parse(res.content[0]!.text);
    expect(result.markdownContent).toContain("## Recoverable context");
    expect(result.markdownContent).toContain("- Env dump: not stored (no copy kept");
    expect(result.markdownContent).not.toContain("memory_more(handle=");
    expect(listOriginals(store).length).toBe(0);
    // Even the handoff body does not echo the secret.
    expect(readFileSync(result.currentMdPath, "utf8")).not.toContain("ghp_1234567890");
  });

  test("handoff recovery obeys the configured originals retention", async () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    writeFileSync(
      join(memoryDir, "settings.json"),
      JSON.stringify({
        version: 1,
        global: { context: { originalsRetentionDays: 1 } },
        projects: {},
      }),
      "utf8",
    );
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const ctx = {
      name: "memory_state_write",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    const res = await dispatchToolCall(
      {
        action: "handoff",
        high_level_goal: INVARIANTS.highLevelGoal,
        current_architecture: INVARIANTS.currentArchitecture,
        completed_tasks: INVARIANTS.completedTasks,
        open_tasks: INVARIANTS.openTasks,
        next_concrete_task: INVARIANTS.nextConcreteTask,
        pre_compaction_context: "retention check payload",
      },
      ctx,
    );
    expect(res.isError).toBeFalsy();
    const row = listOriginals(store)[0]!;
    const lifetime = Date.parse(row.expires_at) - Date.parse(row.created_at);
    expect(lifetime).toBe(24 * 60 * 60 * 1000);
  });
});
