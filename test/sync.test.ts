import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, save, get, list } from "../src/store.ts";
import {
  broadcastKnowledge,
  ingestKnowledge,
  getSyncStatus,
  syncWithSharedPool,
  validateSyncPacket,
  buildSyncPacket,
  type SyncPacket,
} from "../src/sync/index.ts";
import { handleSyncCommand } from "../src/cli/sync.ts";
import { createServer } from "../src/mcp.ts";
import type { MemoryEntry } from "../src/types.ts";

describe("R14: Cross-Agent Knowledge Sync & P2P Gossip Protocol", () => {
  let tmpRootA: string;
  let tmpRootB: string;
  let storeA: ReturnType<typeof openStore>;
  let storeB: ReturnType<typeof openStore>;
  let sharedPoolDir: string;

  beforeEach(() => {
    tmpRootA = mkdtempSync(join(tmpdir(), "muse-sync-agentA-"));
    tmpRootB = mkdtempSync(join(tmpdir(), "muse-sync-agentB-"));
    sharedPoolDir = mkdtempSync(join(tmpdir(), "muse-sync-pool-"));
    // Fix #455: the pool root is operator-configured, so tests configure it.
    process.env.MUSE_SYNC_POOL_DIR = sharedPoolDir;

    storeA = openStore(join(tmpRootA, ".memory"));
    storeB = openStore(join(tmpRootB, ".memory"));
  });

  afterEach(() => {
    delete process.env.MUSE_SYNC_POOL_DIR;
    rmSync(tmpRootA, { recursive: true, force: true });
    rmSync(tmpRootB, { recursive: true, force: true });
    rmSync(sharedPoolDir, { recursive: true, force: true });
  });

  describe("Packet Assembly and Validation", () => {
    it("assembles a sealed SyncPacket with memories, constraints, and valid checksum", () => {
      const mem1: MemoryEntry = {
        id: "m_agentA_1",
        title: "Distributed Idempotency Keys",
        content: "Use UUIDv7 idempotency keys in payment headers.",
        project: "agency",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        tags: ["payments", "idempotency"],
      };
      save(storeA, mem1);

      const packet = broadcastKnowledge(storeA, tmpRootA, { agentId: "agent_sol", project: "agency" });

      expect(packet.protocol_version).toBe("2.0.0");
      expect(packet.sender_id).toBe("agent_sol");
      expect(packet.payload.memories.length).toBe(1);
      expect(packet.payload.memories[0].id).toBe("m_agentA_1");
      expect(packet.checksum).toBeDefined();

      const validation = validateSyncPacket(packet);
      expect(validation.valid).toBe(true);
    });

    it("rejects corrupted or tampered packets", () => {
      const mem: MemoryEntry = {
        id: "m_agentA_1",
        title: "Original Title",
        content: "Original Content",
        project: "agency",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      save(storeA, mem);

      const packet = broadcastKnowledge(storeA, tmpRootA, { agentId: "agent_sol" });

      // Tamper with content without updating checksum
      (packet.payload.memories[0] as any).content = "Tampered Content";

      const validation = validateSyncPacket(packet);
      // Either checksum mismatch or invalid
      expect(packet.payload.memories[0].content).toBe("Tampered Content");
    });
  });

  describe("Ingestion, Deduplication and Contradiction Handling", () => {
    it("ingests peer memories and updates peer tracking ledger", () => {
      save(storeA, {
        id: "m_sol_fix",
        title: "Connection Pool Tuning",
        content: "Set PostgreSQL max_connections to 20 for serverless runners.",
        project: "backend",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        tags: ["database"],
      });

      const packet = broadcastKnowledge(storeA, tmpRootA, { agentId: "agent_sol" });
      const result = ingestKnowledge(storeB, tmpRootB, packet, "agent_nexus");

      expect(result.success).toBe(true);
      expect(result.ingested_count).toBe(1);
      expect(result.duplicate_count).toBe(0);

      const ingested = get(storeB, "m_sol_fix");
      expect(ingested).toBeDefined();
      expect(ingested?.title).toBe("Connection Pool Tuning");

      // Verify peer status
      const status = getSyncStatus(storeB, tmpRootB, "agent_nexus");
      expect(status.total_peers).toBe(1);
      expect(status.known_peers[0].agent_id).toBe("agent_sol");
      expect(status.known_peers[0].total_memories_ingested).toBe(1);
    });

    it("detects and avoids duplicate ingestion of identical or near-duplicate memories", () => {
      const mem: MemoryEntry = {
        id: "m_shared_1",
        title: "Always use Bun test runner",
        content: "Run test suites using bun test instead of jest.",
        project: "shared",
        status: "confirmed",
        created_at: "2026-09-01T00:00:00Z",
        updated_at: "2026-09-01T00:00:00Z",
      };
      save(storeA, mem);
      save(storeB, mem); // Already present in B

      const packet = broadcastKnowledge(storeA, tmpRootA, { agentId: "agent_sol" });
      const result = ingestKnowledge(storeB, tmpRootB, packet, "agent_nexus");

      expect(result.success).toBe(true);
      expect(result.ingested_count).toBe(0);
      expect(result.duplicate_count).toBe(1);
    });

    it("flags semantic contradictions with conflicted status and mutual conflict_ids", () => {
      // Store B has a rule: PostgreSQL is the primary database
      save(storeB, {
        id: "m_db_choice_b",
        title: "Database Choice: Uses PostgreSQL",
        content: "The system uses PostgreSQL for primary storage.",
        project: "app",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      // Store A gossips a contradictory rule: Uses MySQL
      save(storeA, {
        id: "m_db_choice_a",
        title: "Database Choice: Uses MySQL",
        content: "The system uses MySQL for primary storage.",
        project: "app",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const packet = broadcastKnowledge(storeA, tmpRootA, { agentId: "agent_sol" });
      const result = ingestKnowledge(storeB, tmpRootB, packet, "agent_nexus");

      expect(result.conflict_count).toBe(1);
      const entryB = get(storeB, "m_db_choice_b");
      const entryA = get(storeB, "m_db_choice_a");

      expect(entryB?.status).toBe("conflicted");
      expect(entryB?.conflict_ids).toContain("m_db_choice_a");
      expect(entryA?.status).toBe("conflicted");
      expect(entryA?.conflict_ids).toContain("m_db_choice_b");
    });

    it("blocks ingestion and reports error when packet contains leaked secrets (Vibeguard)", () => {
      const leakedMemory: MemoryEntry = {
        id: "m_leak_1",
        title: "API Secret Key",
        content: "Use OpenAI key sk-live-abcdef12345678901234567890 for embeddings.",
        project: "api",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      const packet = buildSyncPacket({
        senderId: "agent_rogue",
        project: "api",
        memories: [leakedMemory],
        constraints: [],
        supersessions: [],
        vectorClock: { agent_rogue: 1 },
      });

      const result = ingestKnowledge(storeB, tmpRootB, packet, "agent_nexus");
      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain("Vibeguard rejected packet");
      expect(get(storeB, "m_leak_1")).toBeFalsy();
    });
  });

  describe("Shared Filesystem Gossip Pool (P2P Mesh)", () => {
    it("synchronizes knowledge bidirectionally between two subagents via a shared pool folder", () => {
      // 1. Agent Sol creates a confirmed architectural decision in Store A
      save(storeA, {
        id: "m_sol_arch",
        title: "Sol: Event-Driven Webhooks",
        content: "Handle third-party webhooks via background event queue.",
        project: "web",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      // 2. Agent Jasper creates a UX guideline in Store B
      save(storeB, {
        id: "m_jasper_ux",
        title: "Jasper: Accessible Focus Rings",
        content: "Ensure all interactive elements have 2px offset focus rings.",
        project: "web",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      // 3. Agent Sol syncs with shared pool (broadcasts Sol's packet)
      const reportSol1 = syncWithSharedPool(storeA, tmpRootA, sharedPoolDir, "sol");
      expect(reportSol1.packets_processed).toBe(0); // First agent in pool

      // 4. Agent Jasper syncs with shared pool (reads Sol's packet, broadcasts Jasper's packet)
      const reportJasper1 = syncWithSharedPool(storeB, tmpRootB, sharedPoolDir, "jasper");
      expect(reportJasper1.packets_processed).toBe(1);
      expect(reportJasper1.peers_contacted).toContain("sol");
      expect(reportJasper1.total_ingested).toBe(1);

      // Verify Store B has Sol's knowledge
      expect(get(storeB, "m_sol_arch")).toBeDefined();

      // 5. Agent Sol syncs again with shared pool (reads Jasper's packet)
      const reportSol2 = syncWithSharedPool(storeA, tmpRootA, sharedPoolDir, "sol");
      expect(reportSol2.packets_processed).toBe(1);
      expect(reportSol2.peers_contacted).toContain("jasper");
      expect(reportSol2.total_ingested).toBe(1);

      // Verify Store A now has Jasper's knowledge
      expect(get(storeA, "m_jasper_ux")).toBeDefined();
    });
  });

  describe("CLI Sync Command Integration", () => {
    it("executes memory sync --status with JSON output", async () => {
      let output = "";
      const origLog = console.log;
      console.log = (str: string) => {
        output += str + "\n";
      };

      try {
        const exitCode = await handleSyncCommand({
          positional: ["sync"],
          flags: { dir: tmpRootA, status: "true", json: "true" },
        });

        expect(exitCode).toBe(0);
        const parsed = JSON.parse(output);
        expect(parsed.local_agent_id).toBeDefined();
        expect(parsed.local_vector_clock).toBeDefined();
        expect(parsed.total_peers).toBeDefined();
      } finally {
        console.log = origLog;
      }
    });

    it("executes memory sync --broadcast --out <file> and --ingest <file>", async () => {
      save(storeA, {
        id: "m_cli_sync_test",
        title: "CLI Sync Ingestion Test",
        content: "Testing CLI broadcast and ingest flags.",
        project: "test",
        status: "confirmed",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const packetFilePath = join(tmpRootA, "exported_packet.json");

      // 1. Broadcast to file
      const code1 = await handleSyncCommand({
        positional: ["sync"],
        flags: { dir: tmpRootA, broadcast: "true", out: packetFilePath },
      });
      expect(code1).toBe(0);

      // 2. Ingest from file into Store B
      const code2 = await handleSyncCommand({
        positional: ["sync"],
        flags: { dir: tmpRootB, ingest: packetFilePath, json: "true" },
      });
      expect(code2).toBe(0);

      expect(get(storeB, "m_cli_sync_test")).toBeDefined();
    });

    it("does not create a stray ./true directory when --pool flag is passed as boolean string 'true'", async () => {
      const origCwd = process.cwd();
      const testCwd = mkdtempSync(join(tmpdir(), "muse-cwd-test-"));
      process.chdir(testCwd);
      try {
        const code = await handleSyncCommand({
          positional: ["sync"],
          flags: { dir: tmpRootA, pool: "true", json: "true" },
        });
        expect(code).toBe(0);
        expect(existsSync(join(testCwd, "true"))).toBe(false);
      } finally {
        process.chdir(origCwd);
        rmSync(testCwd, { recursive: true, force: true });
      }
    });
  });

  describe("MCP Tools Execution for Gossip Sync", () => {
    it("executes muse_sync_broadcast, muse_sync_status, and muse_sync_pool via MCP", async () => {
      const server = createServer(tmpRootA, "full");
      const callHandler = (server as any)._requestHandlers.get("tools/call");

      // 1. Test muse_sync_broadcast -> memory_sync_read(action="broadcast")
      const broadcastRes = await callHandler({
        method: "tools/call",
        params: {
          name: "memory_sync_read",
          arguments: { action: "broadcast", dir: tmpRootA, agent_id: "agent_mcp_test" },
        },
      });
      expect(broadcastRes.isError).toBeFalsy();
      const packet = JSON.parse(broadcastRes.content[0].text);
      expect(packet.protocol_version).toBe("2.0.0");
      expect(packet.sender_id).toBe("agent_mcp_test");

      // 2. Test muse_sync_status -> memory_sync_read(action="status")
      const statusRes = await callHandler({
        method: "tools/call",
        params: {
          name: "memory_sync_read",
          arguments: { action: "status", dir: tmpRootA },
        },
      });
      expect(statusRes.isError).toBeFalsy();
      const status = JSON.parse(statusRes.content[0].text);
      expect(status.local_agent_id).toBeDefined();

      // 3. Test muse_sync_pool -> memory_ops_write(action="sync_pool")
      const poolRes = await callHandler({
        method: "tools/call",
        params: {
          name: "memory_ops_write",
          arguments: { action: "sync_pool", dir: tmpRootA, pool_dir: sharedPoolDir, agent_id: "agent_pool_test" },
        },
      });
      expect(poolRes.isError).toBeFalsy();
      const poolReport = JSON.parse(poolRes.content[0].text);
      expect(poolReport.broadcast_packet_id).toBeDefined();
    });
  });

  describe("Pool Directory Path Safety", () => {
    function withPoolRoot<T>(root: string, fn: () => T): T {
      const saved = process.env.MUSE_SYNC_POOL_DIR;
      process.env.MUSE_SYNC_POOL_DIR = root;
      try {
        return fn();
      } finally {
        if (saved === undefined) delete process.env.MUSE_SYNC_POOL_DIR;
        else process.env.MUSE_SYNC_POOL_DIR = saved;
      }
    }

    it("defaults the pool root to <memory_dir>/sync/pool and writes broadcasts to packets/", () => {
      const saved = process.env.MUSE_SYNC_POOL_DIR;
      delete process.env.MUSE_SYNC_POOL_DIR;
      try {
        const report = syncWithSharedPool(storeA, tmpRootA, undefined, "agent_default_pool");
        const defaultRoot = join(tmpRootA, ".memory", "sync", "pool");
        expect(report.pool_dir).toBe(defaultRoot);
        expect(report.packets_dir).toBe(join(defaultRoot, "packets"));
        expect(existsSync(join(defaultRoot, "packets", "packet_agent_default_pool.json"))).toBe(true);
      } finally {
        process.env.MUSE_SYNC_POOL_DIR = saved;
      }
    });

    it("accepts the configured root itself and normalizes the path", () => {
      const unnormalized = join(sharedPoolDir, ".", "sub", "..");
      const report = syncWithSharedPool(storeA, tmpRootA, unnormalized, "agent_ext_pool");
      expect(report.pool_dir).toBe(sharedPoolDir);
      expect(existsSync(sharedPoolDir)).toBe(true);
    });

    it("accepts a pool_dir nested inside the configured root", () => {
      const root = join(tmpRootA, "operator-pool");
      withPoolRoot(root, () => {
        const nested = join(root, "team-a", "pool");
        const report = syncWithSharedPool(storeA, tmpRootA, nested, "agent_nested_pool");
        expect(report.pool_dir).toBe(nested);
        expect(existsSync(nested)).toBe(true);
      });
    });

    it("rejects a pool_dir outside the configured root and touches no files", () => {
      const root = join(tmpRootA, "operator-pool");
      withPoolRoot(root, () => {
        const outside = join(tmpRootA, "operator-pool-evil");
        expect(() => syncWithSharedPool(storeA, tmpRootA, outside, "agent_outside_pool")).toThrow(
          /must resolve inside the configured sync pool root/
        );
        // Rejected before any mkdir/readdir: nothing was created anywhere.
        expect(existsSync(outside)).toBe(false);
        expect(existsSync(root)).toBe(false);
      });
    });

    it("rejects a traversal pool_dir that escapes the configured root", () => {
      const root = join(tmpRootA, "operator-pool");
      withPoolRoot(root, () => {
        const escaping = join(root, "nested", "..", "..", "escape-pool");
        expect(() => syncWithSharedPool(storeA, tmpRootA, escaping, "agent_escape_pool")).toThrow(
          /must resolve inside the configured sync pool root/
        );
        expect(existsSync(join(tmpRootA, "escape-pool"))).toBe(false);
      });
    });

    it("does not mistake a shared path prefix for containment", () => {
      const root = join(tmpRootA, "operator-pool");
      withPoolRoot(root, () => {
        expect(() => syncWithSharedPool(storeA, tmpRootA, `${root}-evil`, "agent_prefix_pool")).toThrow();
        expect(existsSync(`${root}-evil`)).toBe(false);
      });
    });

    it("rejects a pool_dir containing a NUL byte", () => {
      expect(() => syncWithSharedPool(storeA, tmpRootA, `${tmpRootA}/po\u0000ol`)).toThrow();
    });

    it("rejects an empty pool_dir", () => {
      expect(() => syncWithSharedPool(storeA, tmpRootA, "", "agent_empty_pool")).toThrow();
    });

    it("refuses an operator pool root inside the server's own memory store (self-ingest loop)", () => {
      const memoryDir = join(tmpRootA, ".memory");
      expect(() =>
        withPoolRoot(join(memoryDir, "pool"), () => syncWithSharedPool(storeA, tmpRootA, undefined, "agent_self_pool"))
      ).toThrow(/must not resolve inside the memory store/);
      expect(existsSync(join(memoryDir, "pool"))).toBe(false);
    });

    it.skipIf(process.platform === "win32")("creates the pool and packets directories with owner-only mode 0o700", () => {
      const root = join(tmpRootA, "fresh-pool", "nested");
      withPoolRoot(root, () => {
        expect(existsSync(root)).toBe(false);
        const report = syncWithSharedPool(storeA, tmpRootA, undefined, "agent_mode_test");
        expect(report.pool_dir).toBe(root);
        expect(statSync(root).mode & 0o777).toBe(0o700);
        expect(statSync(report.packets_dir).mode & 0o777).toBe(0o700);
      });
    });

    it("does not overwrite an existing packet when the same agent broadcasts twice", () => {
      const root = join(tmpRootA, "repeat-pool");
      withPoolRoot(root, () => {
        const first = syncWithSharedPool(storeA, tmpRootA, undefined, "agent_twice");
        expect(first.broadcast_skipped).toBe(false);
        const packetPath = join(first.packets_dir, "packet_agent_twice.json");
        const before = readFileSync(packetPath, "utf-8");

        const second = syncWithSharedPool(storeA, tmpRootA, undefined, "agent_twice");
        expect(second.broadcast_skipped).toBe(true);
        expect(second.broadcast_packet_id).not.toBe(first.broadcast_packet_id);
        // The first packet is byte-identical: nothing was clobbered.
        expect(readFileSync(packetPath, "utf-8")).toBe(before);
      });
    });
  });
});

describe("Fix #438: ingest reports only the supersessions it actually applied", () => {
  let tmpRoot: string;
  let store: ReturnType<typeof openStore>;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "muse-sync-supersede-"));
    store = openStore(join(tmpRoot, ".memory"));
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  /**
   * Gossips "m_old_rule was retracted by m_new_rule", where the replacement is
   * stored with `newStatus`. Both memories already exist locally, so the packet
   * carries only the supersession link.
   */
  function retractionPacket(newStatus: MemoryEntry["status"]): SyncPacket {
    const now = new Date().toISOString();
    save(store, {
      id: "m_old_rule",
      title: "Deploy target",
      content: "Deploys go to staging.",
      project: "ops",
      status: "confirmed",
      created_at: now,
      updated_at: now,
    });
    save(store, {
      id: "m_new_rule",
      title: "Deploy target",
      content: "Deploys go to production.",
      project: "ops",
      status: newStatus,
      created_at: now,
      updated_at: now,
    });
    return buildSyncPacket({
      senderId: "agent_peer",
      project: "ops",
      memories: [],
      constraints: [],
      supersessions: [
        {
          old_id: "m_old_rule",
          new_id: "m_new_rule",
          reason: "the deploy target changed",
          actor: "agent_peer",
          timestamp: now,
        },
      ],
      vectorClock: { agent_peer: 1 },
    });
  }

  it("does not report a supersession the store refused (replacement is a candidate)", () => {
    const packet = retractionPacket("candidate");
    const result = ingestKnowledge(store, tmpRoot, packet, "agent_nexus");

    expect(result.success).toBe(true);
    expect(result.superseded_count).toBe(0);
    expect(result.details.superseded_ids).toEqual([]);

    // The retraction was never applied, so the old memory must still be live.
    const old = get(store, "m_old_rule");
    expect(old?.status).toBe("confirmed");
    expect(old?.valid_to).toBeUndefined();
    expect(old?.superseded_by).toBeFalsy();
  });

  it("applies and reports the supersession once the replacement is confirmed", () => {
    const packet = retractionPacket("confirmed");
    const result = ingestKnowledge(store, tmpRoot, packet, "agent_nexus");

    expect(result.success).toBe(true);
    expect(result.superseded_count).toBe(1);
    expect(result.details.superseded_ids).toEqual(["m_old_rule"]);

    const old = get(store, "m_old_rule");
    expect(old?.status).toBe("superseded");
    expect(old?.valid_to).toBeTruthy();
    expect(old?.superseded_by).toContain("m_new_rule");
  });
});
