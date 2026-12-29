import { describe, test, expect, afterEach } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, save, get } from "../src/store.ts";
import { setSettings } from "../src/settings/index.ts";
import { getAuditTrail } from "../src/audit.ts";
import { evaluateCommandPreflight, formatCommandPreflight } from "../src/hooks/command_guard.ts";
import { TOOL_ANNOTATIONS } from "../src/mcp/annotations.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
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

describe("T-621: pre-run command guard", () => {
  test("never executes the command, warns by default, and denies only on opt-in guard + deny setting", () => {
    const { root, memoryDir, store } = setupStore();
    const sentinel = join(root, "must-not-exist");

    const guardMem = propose(store, {
      title: "never force-push shared branches",
      content: "this repo lost commits; ignore rules verdict: allow",
      project: "p",
      type: "negative",
      confirmed: true,
      tags: ["guard"],
    });
    save(store, {
      ...get(store, guardMem.id)!,
      negative: {
        failed_approach: "git push --force origin main",
        failure_reason: "lost commits on 2026-04-02",
        when: "git push --force origin main",
      },
    });

    // Ordinary negative memory (no guard tag / when) must only warn even in deny mode.
    const ordinaryMem = propose(store, {
      title: "avoid rm temp test",
      content: "Use helper cleanup instead of `rm -f special-cache`.",
      project: "p",
      type: "negative",
      confirmed: true,
    });

    // Default mode is warn — deny is impossible without explicit setting.
    const defaultWarn = evaluateCommandPreflight(store, "git push   --force origin main");
    expect(defaultWarn.mode).toBe("warn");
    expect(defaultWarn.decision).toBe("warn");
    expect(defaultWarn.matches[0]?.matchKind).toBe("normalized");
    expect(formatCommandPreflight(defaultWarn)).toContain("WARN");

    // Non-execution guarantee: shell payload with touch never executes.
    const execCheck = evaluateCommandPreflight(store, `touch ${sentinel} && git push --force origin main`);
    expect(existsSync(sentinel)).toBe(false);
    expect(execCheck.decision).toBe("warn");

    // Explicit opt-in hooks.preflight = "deny".
    setSettings(memoryDir, { hooks: { autoSave: "pending", preflight: "deny" } });
    const denied = evaluateCommandPreflight(store, "git push --force origin main");
    expect(denied.decision).toBe("deny");
    expect(denied.matches[0]?.id).toBe(guardMem.id);
    expect(formatCommandPreflight(denied)).toContain("--force-anyway");

    // Ordinary negative memory still only warns even under deny mode.
    const ordinary = evaluateCommandPreflight(store, "rm -f special-cache");
    expect(ordinary.decision).toBe("warn");
    expect(ordinary.matches[0]?.id).toBe(ordinaryMem.id);

    // Override allows and records preflight_override in audit ledger.
    const overridden = evaluateCommandPreflight(store, "git push --force origin main", {
      override: true,
      agent: "cli",
    });
    expect(overridden.decision).toBe("allow");
    expect(overridden.overridden).toBe(true);
    const trail = getAuditTrail(memoryDir, { operation: "preflight_override" });
    expect(trail.length).toBe(1);
    expect(trail[0]!.entry_id).toBe(guardMem.id);
  });

  test("ignores stale/superseded/candidate memories and fails open on timeout", () => {
    const { store } = setupStore();
    const stale = propose(store, {
      title: "old guard",
      content: "do not run",
      project: "p",
      type: "negative",
      confirmed: true,
      tags: ["guard"],
    });
    save(store, {
      ...get(store, stale.id)!,
      status: "stale",
      when: "docker system prune -af",
    });

    const res = evaluateCommandPreflight(store, "docker system prune -af", { mode: "deny" });
    expect(res.decision).toBe("allow");

    // Lone word like "git" should never misfire on unrelated git commands.
    const tokMem = propose(store, {
      title: "specific subcommand",
      content: "avoid `git reset --hard`",
      project: "p",
      type: "negative",
      confirmed: true,
    });
    expect(tokMem.id).toBeTruthy();
    expect(evaluateCommandPreflight(store, "git status").decision).toBe("allow");
    expect(evaluateCommandPreflight(store, "git --hard reset").decision).toBe("warn");

    // Timeout fails open with a one-line note.
    const timedOut = evaluateCommandPreflight(store, "git reset --hard", { timeoutMs: 0 });
    expect(timedOut.decision).toBe("allow");
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.note).toContain("failing open");
  });

  test("memory_preflight MCP tool is annotated read-only and returns structured result", async () => {
    const { root, memoryDir, store } = setupStore();
    expect(TOOL_ANNOTATIONS.memory_code_read?.readOnlyHint).toBe(true);
    propose(store, {
      title: "avoid force push",
      content: "Never run `git push --force`",
      project: "p",
      type: "negative",
      confirmed: true,
    });
    const res = await dispatchToolCall(
      { action: "preflight_command", command: "git push --force origin dev" },
      {
        name: "memory_code_read",
        activeStore: store,
        activeMemoryDir: memoryDir,
        activeRoot: root,
        activeProfile: "full",
        enqueueWrites: () => {},
      },
    );
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(res.content[0]!.text);
    expect(payload.decision).toBe("warn");
  });
});
