import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeTempRoot, cleanup } from "./helpers.ts";
import { openStore, propose, get, list, save } from "../src/store.ts";
import { recordSessionStart } from "../src/sessions.ts";
import {
  escapeOkfBody,
  unescapeOkfBody,
  exportOkfBundle,
  importOkfBundle,
  MAX_OKF_FILE_BYTES,
  MAX_OKF_BUNDLE_BYTES,
  MAX_OKF_FILES,
  MAX_OKF_DEPTH,
} from "../src/okf.ts";
import { handleExportCommand } from "../src/cli/lifecycle.ts";
import { handleMigrateCommand } from "../src/cli/ecosystem.ts";
import { main as cliMain } from "../src/cli.ts";
import { METRICS_FILE } from "../src/observability/metrics.ts";
import { getAuditTrail } from "../src/audit.ts";

describe("T-505: Open Knowledge Format (OKF v0.2) export/import", () => {
  let root: string;
  let memoryDir: string;
  let bundleDir: string;

  beforeEach(() => {
    root = makeTempRoot();
    memoryDir = join(root, ".memory");
    bundleDir = join(root, "okf-bundle");
  });

  afterEach(() => {
    cleanup(root);
  });

  test("bijective <!-- okf-entry --> escaping round-trips arbitrary strings", () => {
    const samples = [
      "plain content",
      "before <!-- okf-entry --> after",
      "already escaped <!--\\ okf-entry --> here",
      "double escaped <!--\\\\ okf-entry --> here",
      "no spaces <!--okf-entry--> and upper <!-- OKF-ENTRY -->",
      "mixed <!-- okf-entry --> and <!--\\ okf-entry --> and <!--\\\\\\ okf-entry -->\n---\nbody rule\n",
      "\n<!-- okf-entry -->\n---\nfake: frontmatter\n---\n",
    ];

    for (const sample of samples) {
      const escaped = escapeOkfBody(sample);
      expect(escaped).not.toMatch(/<!--\s*okf-entry\s*-->/i);
      expect(unescapeOkfBody(escaped)).toBe(sample);
    }
  });

  test("export uses <type>/<slug>.md <= 50 and stacked <type>.md > 50, honoring --split", () => {
    const store = openStore(memoryDir);
    for (let i = 0; i < 55; i++) {
      propose(store, {
        title: `Discovery ${i}`,
        content: `Discovery body ${i} with <!-- okf-entry --> marker`,
        project: "okf",
        type: "discovery",
        tags: ["auto"],
        confirmed: true,
      });
    }
    for (let i = 0; i < 3; i++) {
      propose(store, {
        title: `Decision ${i}`,
        content: `Decision body ${i}`,
        project: "okf",
        type: "decision",
        confirmed: true,
      });
    }

    const autoRes = exportOkfBundle(store, bundleDir, { split: "auto" });
    expect(autoRes.exported).toBe(58);
    expect(autoRes.stackedTypes).toEqual(["discovery"]);
    expect(existsSync(join(bundleDir, "memories", "discovery.md"))).toBe(true);
    expect(existsSync(join(bundleDir, "memories", "discovery"))).toBe(false);
    expect(readdirSync(join(bundleDir, "memories", "decision")).length).toBe(3);

    const fileBundle = join(root, "bundle-file");
    const fileRes = exportOkfBundle(store, fileBundle, { split: "file" });
    expect(fileRes.stackedTypes).toEqual([]);
    expect(readdirSync(join(fileBundle, "memories", "discovery")).length).toBe(55);

    const typeBundle = join(root, "bundle-type");
    const typeRes = exportOkfBundle(store, typeBundle, { split: "type" });
    expect(typeRes.stackedTypes).toEqual(["decision", "discovery"]);
    expect(existsSync(join(typeBundle, "memories", "decision.md"))).toBe(true);
    expect(existsSync(join(typeBundle, "memories", "discovery.md"))).toBe(true);
  });

  test("100-entry round-trip preserves content and metadata across stacked and individual files", () => {
    const store = openStore(memoryDir);
    const createdIds: string[] = [];

    for (let i = 0; i < 60; i++) {
      const e = propose(store, {
        title: i % 2 === 0 ? `Shared Discovery Title` : `Discovery Item ${i}`,
        content:
          i === 7
            ? "Body with <!-- okf-entry --> and\n---\nhorizontal rule\n\n<!--\\ okf-entry -->\n"
            : `Discovery content #${i} preserving metadata.`,
        project: "proj-alpha",
        type: "discovery",
        tags: ["okf", `b${i % 5}`],
        salience: 0.75,
        provenance: { channel: "cli", agent: "tester" },
        confirmed: i % 3 === 0,
      });
      e.confidence = Number((0.2 + (i % 8) * 0.1).toFixed(2));
      save(store, e);
      createdIds.push(e.id);
    }

    for (let i = 0; i < 20; i++) {
      const e = propose(store, {
        title: `Architecture Decision ${i}`,
        content: `ADR body ${i}\n\n---\nDetails for ${i}`,
        project: "proj-alpha",
        type: "decision",
        tags: ["arch"],
        temporal_mode: "current",
        confirmed: true,
      });
      createdIds.push(e.id);
    }

    for (let i = 0; i < 10; i++) {
      const e = propose(store, {
        title: `Bug Fix ${i}`,
        content: `Fixed null check ${i}`,
        project: "proj-beta",
        type: "fix",
        tags: ["bugfix"],
        confirmed: true,
      });
      createdIds.push(e.id);
    }

    for (let i = 0; i < 10; i++) {
      const e = propose(store, {
        title: `Invariant Constraint ${i}`,
        content: `Never bypass gate ${i}`,
        project: "proj-alpha",
        type: "constraint",
        pinned: true,
        confirmed: true,
      });
      createdIds.push(e.id);
    }

    expect(createdIds.length).toBe(100);

    const exportRes = exportOkfBundle(store, bundleDir, { split: "auto" });
    expect(exportRes.exported).toBe(100);
    expect(exportRes.stackedTypes).toEqual(["discovery"]);

    const destRoot = makeTempRoot();
    try {
      const destMemoryDir = join(destRoot, ".memory");
      const destStore = openStore(destMemoryDir);

      const importRes = importOkfBundle(destStore, bundleDir);
      expect(importRes.failed).toBe(0);
      expect(importRes.skipped).toBe(0);
      expect(importRes.imported).toBe(100);
      expect(importRes.would_import).toBe(100);

      const originalMap = new Map(list(store).map((e) => [e.id, e]));
      const roundTripped = list(destStore);
      expect(roundTripped.length).toBe(100);

      for (const importedEntry of roundTripped) {
        const orig = originalMap.get(importedEntry.id);
        expect(orig).toBeDefined();
        expect(importedEntry.title).toBe(orig!.title);
        expect(importedEntry.content).toBe(orig!.content);
        expect(importedEntry.type).toBe(orig!.type);
        expect(importedEntry.status).toBe(orig!.status);
        expect(importedEntry.project).toBe(orig!.project);
        expect(importedEntry.tags).toEqual(orig!.tags);
        expect(importedEntry.created_at).toBe(orig!.created_at);
        expect(importedEntry.updated_at).toBe(orig!.updated_at);
        expect(importedEntry.source).toBe(orig!.source);
        expect(importedEntry.pinned).toBe(orig!.pinned);
        expect(importedEntry.salience).toBe(orig!.salience);
        expect(importedEntry.temporal_mode).toBe(orig!.temporal_mode);
        expect(importedEntry.provenance).toEqual(orig!.provenance);
        expect(importedEntry.confidence).toBe(orig!.confidence);
      }

      // Re-importing without overwrite skips all 100
      const secondImport = importOkfBundle(destStore, bundleDir);
      expect(secondImport.imported).toBe(0);
      expect(secondImport.skipped).toBe(100);
      expect(secondImport.failed).toBe(0);
    } finally {
      cleanup(destRoot);
    }
  });

  test("exports daily-summaries/, sessions/, and metrics/overview.md when present, and import reads only memories/", () => {
    const store = openStore(memoryDir);
    const { sessionId } = recordSessionStart(store, "okf-proj", "Testing session export");
    const e = propose(store, {
      title: "Session Discovery",
      content: "Captured during active session.",
      project: "okf-proj",
      type: "discovery",
      session_id: sessionId,
      confirmed: true,
    });

    writeFileSync(
      join(memoryDir, METRICS_FILE),
      JSON.stringify({ ts: new Date().toISOString(), tool: "get_context", durationMs: 2.5, ok: true }) + "\n",
      "utf8",
    );

    const res = exportOkfBundle(store, bundleDir);
    expect(res.includedDailySummaries).toBeGreaterThanOrEqual(1);
    expect(res.includedSessions).toBeGreaterThanOrEqual(1);
    expect(res.includedMetricsOverview).toBe(true);
    expect(existsSync(join(bundleDir, "metrics", "overview.md"))).toBe(true);
    expect(readdirSync(join(bundleDir, "daily-summaries")).length).toBeGreaterThanOrEqual(1);
    expect(readdirSync(join(bundleDir, "sessions")).length).toBeGreaterThanOrEqual(1);

    // Add a non-memories markdown file outside memories/ that looks like a memory
    mkdirSync(join(bundleDir, "extra"), { recursive: true });
    writeFileSync(
      join(bundleDir, "extra", "should-ignore.md"),
      "---\nid: m_999_ignored\ntitle: Ignored\ntype: discovery\nstatus: confirmed\nproject: okf-proj\ntags: []\ncreated_at: 2026-01-01T00:00:00.000Z\nupdated_at: 2026-01-01T00:00:00.000Z\nsource: external\n---\nShould not be imported\n",
      "utf8",
    );

    const destRoot = makeTempRoot();
    try {
      const destStore = openStore(join(destRoot, ".memory"));
      const imp = importOkfBundle(destStore, bundleDir);
      expect(imp.imported).toBe(2); // session start + Session Discovery
      expect(get(destStore, e.id)).not.toBeNull();
      expect(get(destStore, "m_999_ignored")).toBeNull();
    } finally {
      cleanup(destRoot);
    }
  });

  test("dry-run writes nothing and returns {would_import, skipped, failed} with Vibeguard secret defense", () => {
    const store = openStore(memoryDir);
    const existing = propose(store, {
      title: "Already Present",
      content: "Existing entry in target store.",
      project: "okf",
      type: "decision",
      confirmed: true,
    });

    // Build an OKF bundle with: 1 existing, 2 new valid, 1 secret, 1 invalid schema
    const memDir = join(bundleDir, "memories", "decision");
    mkdirSync(memDir, { recursive: true });

    const writeDoc = (name: string, fm: Record<string, unknown>, body: string) => {
      const lines = ["---"];
      for (const [k, v] of Object.entries(fm)) {
        lines.push(`${k}: ${JSON.stringify(v)}`);
      }
      lines.push("---", body);
      writeFileSync(join(memDir, name), lines.join("\n"), "utf8");
    };

    writeDoc(
      "existing.md",
      {
        id: existing.id,
        title: existing.title,
        type: "decision",
        status: "confirmed",
        project: "okf",
        tags: [],
        created_at: existing.created_at,
        updated_at: existing.updated_at,
        source: "manual",
      },
      existing.content,
    );
    writeDoc(
      "new-1.md",
      {
        id: "m_1001_new1",
        title: "New Valid One",
        type: "decision",
        status: "confirmed",
        project: "okf",
        tags: ["okf"],
        created_at: "2026-02-01T00:00:00.000Z",
        updated_at: "2026-02-01T00:00:00.000Z",
        source: "okf",
      },
      "Valid content one.",
    );
    writeDoc(
      "new-2.md",
      {
        id: "m_1002_new2",
        title: "New Valid Two",
        type: "decision",
        status: "candidate",
        project: "okf",
        tags: [],
        created_at: "2026-02-02T00:00:00.000Z",
        updated_at: "2026-02-02T00:00:00.000Z",
        source: "okf",
      },
      "Valid content two.",
    );

    const fakeGithubToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    writeDoc(
      "secret.md",
      {
        id: "m_1003_secret",
        title: "Leaked Token",
        type: "decision",
        status: "candidate",
        project: "okf",
        tags: [],
        created_at: "2026-02-03T00:00:00.000Z",
        updated_at: "2026-02-03T00:00:00.000Z",
        source: "okf",
      },
      `Do not persist token ${fakeGithubToken}`,
    );

    writeFileSync(join(memDir, "corrupt.md"), "not frontmatter at all", "utf8");

    const beforeCount = list(store).length;
    const beforeAuditLen = getAuditTrail(memoryDir).length;

    const dry = importOkfBundle(store, bundleDir, { dryRun: true });
    expect(dry.dry_run).toBe(true);
    expect(dry.would_import).toBe(2);
    expect(dry.skipped).toBe(1);
    expect(dry.failed).toBe(2);
    expect(dry.imported).toBe(0);
    expect(list(store).length).toBe(beforeCount);
    expect(get(store, "m_1001_new1")).toBeNull();
    expect(getAuditTrail(memoryDir).length).toBe(beforeAuditLen);

    // Live import persists the 2 valid entries and blocks the secret & corrupt ones
    const live = importOkfBundle(store, bundleDir, { dryRun: false });
    expect(live.imported).toBe(2);
    expect(live.skipped).toBe(1);
    expect(live.failed).toBe(2);
    expect(get(store, "m_1001_new1")).not.toBeNull();
    expect(get(store, "m_1002_new2")).not.toBeNull();
    expect(get(store, "m_1003_secret")).toBeNull();
  });

  test("bounded import blocks path traversal symlinks and fails closed on file/bundle/count/depth limits", () => {
    expect(MAX_OKF_FILE_BYTES).toBe(50 * 1024 * 1024);
    expect(MAX_OKF_BUNDLE_BYTES).toBe(64 * 1024 * 1024);
    expect(MAX_OKF_FILES).toBe(10_000);
    expect(MAX_OKF_DEPTH).toBe(32);

    const store = openStore(memoryDir);

    // 1. Symlink traversal outside memories/
    const outsideFile = join(root, "outside-secret.md");
    writeFileSync(outsideFile, "outside", "utf8");
    const travBundle = join(root, "bundle-trav");
    mkdirSync(join(travBundle, "memories", "discovery"), { recursive: true });
    symlinkSync(outsideFile, join(travBundle, "memories", "discovery", "escape.md"));
    expect(() => importOkfBundle(store, travBundle)).toThrow(/traversal|escapes|Security Violation/i);
    expect(list(store).length).toBe(0);

    // 2. Single file > 50 MB (sparse file via truncateSync)
    const bigFileBundle = join(root, "bundle-50mb");
    mkdirSync(join(bigFileBundle, "memories", "discovery"), { recursive: true });
    const bigFile = join(bigFileBundle, "memories", "discovery", "huge.md");
    writeFileSync(bigFile, "", "utf8");
    truncateSync(bigFile, MAX_OKF_FILE_BYTES + 1);
    expect(() => importOkfBundle(store, bigFileBundle)).toThrow(/52428800|byte limit/i);

    // 3. Total bundle > 64 MB across two valid <50 MB files
    const bigBundle = join(root, "bundle-64mb");
    mkdirSync(join(bigBundle, "memories", "discovery"), { recursive: true });
    const part1 = join(bigBundle, "memories", "discovery", "p1.md");
    const part2 = join(bigBundle, "memories", "discovery", "p2.md");
    writeFileSync(part1, "", "utf8");
    writeFileSync(part2, "", "utf8");
    truncateSync(part1, 33 * 1024 * 1024);
    truncateSync(part2, 33 * 1024 * 1024);
    expect(() => importOkfBundle(store, bigBundle)).toThrow(/bundle size|67108864/i);

    // 4. Depth > 32 fails closed; depth == 32 allowed
    const depthOkBundle = join(root, "bundle-depth-32");
    let curOk = join(depthOkBundle, "memories");
    for (let d = 1; d <= 32; d++) curOk = join(curOk, `d${d}`);
    mkdirSync(curOk, { recursive: true });
    expect(importOkfBundle(store, depthOkBundle).imported).toBe(0);

    const depthBadBundle = join(root, "bundle-depth-33");
    let curBad = join(depthBadBundle, "memories");
    for (let d = 1; d <= 33; d++) curBad = join(curBad, `d${d}`);
    mkdirSync(curBad, { recursive: true });
    expect(() => importOkfBundle(store, depthBadBundle)).toThrow(/depth.*32/i);

    // 5. File count limit
    const manyBundle = join(root, "bundle-files");
    mkdirSync(join(manyBundle, "memories", "discovery"), { recursive: true });
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(manyBundle, "memories", "discovery", `f${i}.md`), "x", "utf8");
    }
    expect(() => importOkfBundle(store, manyBundle, { limits: { maxFiles: 5 } })).toThrow(/file count.*5/i);

    // 6. External minimal OKF v0.2 file without x_muse or id imports cleanly
    const extBundle = join(root, "bundle-external");
    mkdirSync(join(extBundle, "memories", "decision"), { recursive: true });
    writeFileSync(
      join(extBundle, "memories", "decision", "use-sqlite.md"),
      "---\nokf_version: \"0.2\"\ntitle: Use SQLite\n---\nStore local state in SQLite.\n",
      "utf8",
    );
    const extRes = importOkfBundle(store, extBundle, { project: "ext-proj" });
    expect(extRes.imported).toBe(1);
    expect(extRes.failed).toBe(0);
    const importedExt = list(store).find((m) => m.title === "Use SQLite");
    expect(importedExt).toBeDefined();
    expect(importedExt!.type).toBe("decision");
    expect(importedExt!.project).toBe("ext-proj");
  });

  test("CLI memory export --okf and memory migrate okf --dry-run work end-to-end", async () => {
    const store = openStore(memoryDir);
    const entry = propose(store, {
      title: "CLI Exported Entry",
      content: "Persisted via CLI OKF flow.",
      project: "cli-okf",
      type: "architecture",
      confirmed: true,
    });

    const expCode = await cliMain(["export", "--dir", root, "--okf", bundleDir, "--split", "auto"]);
    expect(expCode).toBe(0);
    expect(existsSync(join(bundleDir, "memories", "architecture"))).toBe(true);

    const destRoot = makeTempRoot();
    try {
      openStore(join(destRoot, ".memory"));
      const dryCode = await cliMain(["migrate", "okf", bundleDir, "--dir", destRoot, "--dry-run", "--json"]);
      expect(dryCode).toBe(0);
      expect(list(openStore(join(destRoot, ".memory"))).length).toBe(0);

      const liveCode = await cliMain(["migrate", "okf", bundleDir, "--dir", destRoot]);
      expect(liveCode).toBe(0);
      expect(get(openStore(join(destRoot, ".memory")), entry.id)).not.toBeNull();

      // Missing dir returns usage error 2
      const badExport = await handleExportCommand({ positional: [], flags: { dir: root, okf: "true" } });
      expect(badExport).toBe(2);
      const badMigrate = await handleMigrateCommand({ positional: ["okf"], flags: { dir: root } });
      expect(badMigrate).toBe(2);
    } finally {
      cleanup(destRoot);
    }
  });
});
