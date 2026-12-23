import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPostToolUseHook } from "../src/hooks/pack.ts";
import { getSettings, setSettings, validateSettings } from "../src/settings.ts";
import { scanSecrets } from "../src/secrets.ts";

function makeWorkspace(): { root: string; memoryDir: string } {
  const root = mkdtempSync(join(tmpdir(), "muse-t509-"));
  mkdirSync(join(root, ".git"), { recursive: true });
  const memoryDir = join(root, ".memory");
  mkdirSync(memoryDir, { recursive: true });
  return { root, memoryDir };
}

function captureStdout(fn: () => void): string {
  const chunks: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as any;
  try {
    fn();
  } finally {
    process.stdout.write = origWrite;
  }
  return chunks.join("");
}

describe("T-509: Opt-in PostToolUse narration", () => {
  test("flag defaults to false and emits nothing when disabled", () => {
    const { root, memoryDir } = makeWorkspace();
    try {
      expect(getSettings(memoryDir).hooks?.postToolUseNarration).toBe(false);
      expect(validateSettings({ hooks: { autoSave: "pending", postToolUseNarration: "yes" as any } }).valid).toBe(false);

      const out = captureStdout(() =>
        runPostToolUseHook({
          cwd: root,
          session_id: "s1",
          tool_name: "bash",
          tool_input: { command: "bun test" },
          tool_response: "All tests passed",
        }),
      );
      expect(out).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("emits one-line systemMessage and deduplicates identical events within TTL", () => {
    const { root, memoryDir } = makeWorkspace();
    try {
      setSettings(memoryDir, { hooks: { autoSave: false, postToolUseNarration: true } });

      const payload = {
        cwd: root,
        session_id: "s2",
        tool_name: "edit_file",
        tool_input: { file_path: "src/hooks/pack.ts" },
        tool_response: "Updated src/hooks/pack.ts successfully",
      };

      const t0 = 1_700_000_000_000;
      const out1 = captureStdout(() => runPostToolUseHook(payload, { dedupTtlMs: 5000, nowMs: t0 }));
      const lines1 = out1.trimEnd().split("\n");
      expect(lines1).toHaveLength(1);
      const parsed1 = JSON.parse(lines1[0]!) as { systemMessage: string };
      expect(parsed1.systemMessage).toContain("edit_file");
      expect(parsed1.systemMessage).toContain("src/hooks/pack.ts");

      // Identical event inside TTL emits nothing
      const out2 = captureStdout(() => runPostToolUseHook(payload, { dedupTtlMs: 5000, nowMs: t0 + 1000 }));
      expect(out2).toBe("");

      // After TTL expires, emits one line again
      const out3 = captureStdout(() => runPostToolUseHook(payload, { dedupTtlMs: 5000, nowMs: t0 + 6000 }));
      expect(out3.trimEnd().split("\n")).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("never prints secrets and remains fail-open on corrupt lockfile", () => {
    const { root, memoryDir } = makeWorkspace();
    try {
      setSettings(memoryDir, { hooks: { autoSave: false, postToolUseNarration: true } });
      writeFileSync(join(memoryDir, ".post_tool_narration.lock.json"), "{corrupt json", "utf8");

      const fakeSecret = ["ghp", "1234567890abcdef1234567890abcdef1234"].join("_");
      const out = captureStdout(() =>
        runPostToolUseHook({
          cwd: root,
          session_id: "s3",
          tool_name: "bash",
          tool_input: { command: `curl -H "Authorization: Bearer ${fakeSecret}" https://api.example.com` },
          tool_response: `ok ${fakeSecret}`,
        }),
      );

      const parsed = JSON.parse(out.trim()) as { systemMessage: string };
      expect(parsed.systemMessage).not.toContain(fakeSecret);
      expect(scanSecrets(parsed.systemMessage)).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
