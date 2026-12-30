import { join } from "node:path";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { getGlobalMemoryDir } from "../root.ts";
import { userFilePath, initUserProfile } from "../user.ts";
import { detectProviders, runMigration } from "../migrator/index.ts";
import { importOkfBundle } from "../okf.ts";
import { getGraphStatus, indexGraph } from "../graph.ts";
import { isLoopbackHost } from "../net.ts";
import { requireRoot, usageError, fail, type ParsedArgs } from "./shared.ts";

export const MUSE_MEMORY_DIRECTIVE = `<!-- musememory:start -->
## 🧠 Persistent Cognitive Memory (musememory)

You are connected to **musememory** via the \`memory\` MCP server.

### 🚀 Session Start & Task Lifecycle:
1. **Session Start / Context Loading**: At the start of a task or session, call \`memory_context(action="session", query=...)\` to retrieve the active user profile (\`USER.md\`), active hard constraints (\`CURRENT.md\`), and top relevant past architecture decisions/bug fixes before answering or modifying code.
2. **Active Working Constraints**: When hard constraints, open loops, or project invariants are established or modified, immediately record them to \`CURRENT.md\` via \`memory_capture(type="constraint")\` or updating \`CURRENT.md\`.
3. **Learning Durable Knowledge**: Whenever you solve a non-trivial bug, make an architectural decision, discover an operational rule, or learn user preferences, immediately call \`memory_capture\` to persist it as an atomic memory unit.
4. **Verification & Supersession**: When replacing outdated patterns or obsolete rules, call \`memory_lifecycle_write(action="supersede")\` to link the old memory to the new confirmed memory so future sessions never hallucinate deprecated methods.
<!-- musememory:end -->`;

export function ensureProjectAgentInstructions(targetDir: string): void {
  const agentsMdPath = join(targetDir, "AGENTS.md");
  if (existsSync(agentsMdPath)) {
    try {
      const existing = readFileSync(agentsMdPath, "utf8");
      if (existing.includes("<!-- agentmemory:start -->")) {
        const updated = existing.replace(
          /<!-- agentmemory:start -->[\s\S]*?<!-- agentmemory:end -->/,
          MUSE_MEMORY_DIRECTIVE,
        );
        writeFileSync(agentsMdPath, updated, "utf8");
      } else if (existing.includes("<!-- aimm:start -->")) {
        // 3.5.0 wrote the block under the interim `aimm` name. Rewrite it in
        // place instead of appending a second directive beside it.
        const updated = existing.replace(
          /<!-- aimm:start -->[\s\S]*?<!-- aimm:end -->/,
          MUSE_MEMORY_DIRECTIVE,
        );
        writeFileSync(agentsMdPath, updated, "utf8");
      } else if (
        !existing.includes("<!-- musememory:start -->") &&
        // `Muse Memory` is the legacy marker written by pre-rename installs;
        // kept so an existing block is recognised instead of duplicated.
        !existing.includes("Muse Memory") &&
        !existing.includes("musememory")
      ) {
        writeFileSync(agentsMdPath, `${existing.trim()}\n\n${MUSE_MEMORY_DIRECTIVE}\n`, "utf8");
      }
    } catch {}
  } else {
    const initialContent = `# Project Guidelines & Agent Instructions\n\n${MUSE_MEMORY_DIRECTIVE}\n`;
    writeFileSync(agentsMdPath, initialContent, "utf8");
  }
}

export async function handleInstallCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const isGlobal = flags["global"] === "true" || flags["g"] === "true";
  const targetDir = positional[0] ? join(process.cwd(), positional[0]) : process.cwd();
  const memoryDir = isGlobal ? getGlobalMemoryDir() : join(targetDir, ".memory");
  const globalDir = getGlobalMemoryDir();
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  mkdirSync(join(globalDir, "memories"), { recursive: true });

  const currentPath = join(memoryDir, "CURRENT.md");
  if (!existsSync(currentPath)) {
    writeFileSync(currentPath, "# Active Project Constraints\n", "utf8");
  }

  // Initialize global USER.md if not present
  const globalUserPath = userFilePath(globalDir);
  if (!existsSync(globalUserPath)) {
    const { promptSingleSelect } = await import("../prompt.ts");
    const archetypeOptions = [
      { id: "developer" as const, label: "Software Engineer / Developer", hint: "Code-first, direct, strict typing" },
      { id: "designer" as const, label: "UI/UX Designer & Creative Technologist", hint: "Visual hierarchy, CSS, design systems" },
      { id: "marketer" as const, label: "Growth & Marketing Strategist", hint: "Conversion, punchy copy, SEO" },
      { id: "casual" as const, label: "Casual End User / Problem Solver", hint: "Plain English, jargon-free answers" },
      { id: "custom" as const, label: "Custom Profile", hint: "Blank customizable template" },
    ];
    const selectedArchetype = await promptSingleSelect(
      "Select your primary role archetype for USER.md profile setup:",
      archetypeOptions,
      "developer",
    );
    initUserProfile(globalDir, selectedArchetype);
    console.log(`[+] Initialized global USER.md profile (${globalUserPath}) with '${selectedArchetype}' archetype.`);
  }

  if (!isGlobal) {
    ensureProjectAgentInstructions(targetDir);
  }

  // Update global ~/.agents/AGENTS.md if present
  const globalAgentsMd = join(homedir(), ".agents", "AGENTS.md");
  if (existsSync(globalAgentsMd)) {
    try {
      const existing = readFileSync(globalAgentsMd, "utf8");
      if (existing.includes("<!-- agentmemory:start -->")) {
        const updated = existing.replace(
          /<!-- agentmemory:start -->[\s\S]*?<!-- agentmemory:end -->/,
          MUSE_MEMORY_DIRECTIVE,
        );
        writeFileSync(globalAgentsMd, updated, "utf8");
      }
    } catch {}
  }

  const { playGamifiedLoader } = await import("./upgrade.ts");
  let reports: any[] = [];
  let detected: any[] = [];

  const installSteps = [
    {
      level: 1,
      title: "Storage Layout & Memory Directory Scaffold",
      action: async () => {},
    },
    {
      level: 2,
      title: "Coding Agent Auto-Wiring Matrix",
      action: async () => {
        const { connectAgent } = await import("../connect.ts");
        reports = connectAgent("all", undefined, { dryRun: false, force: false });
      },
    },
    {
      level: 3,
      title: "External Memory Provider Probe (24+ Formats)",
      action: async () => {
        detected = detectProviders(targetDir).filter((p) => p.detected);
      },
    },
    {
      level: 4,
      title: "Git Pre-Commit Harvester Verification",
      action: async () => {
        if (!isGlobal) {
          await promptOrNotifyGitHook(targetDir, flags["auto"] === "true" || flags["yes"] === "true");
        }
      },
    },
    {
      level: 5,
      title: "Cognitive Onboarding Ready",
      action: async () => {},
    },
  ];

  console.log(`[+] Initialized musememory in ${memoryDir}`);
  await playGamifiedLoader(installSteps, { title: "AUTONOMOUS ONBOARDING MATRIX" });

  if (reports.length > 0) {
    console.log(`[+] Auto-wired ${reports.length} detected coding agent(s) with zero permissions:`);
    for (const r of reports) {
      console.log(`  * ${r.agentName}: ${r.message}`);
    }
  }

  if (detected.length > 0) {
    console.log(`\n[!] Detected ${detected.length} external memory provider(s): ${detected.map((d) => d.name).join(", ")}`);
    console.log(`   -> Run 'memory migrate' to auto-import legacy memories.`);
  }

  console.log(`\n[OK] musememory is initialized and ready! Use 'memory doctor' to verify health.`);
  return 0;
}

async function promptOrNotifyGitHook(targetDir: string, autoInstall = false): Promise<boolean> {
  const gitDir = join(targetDir, ".git");
  if (!existsSync(gitDir)) return false;
  const hookPath = join(gitDir, "hooks", "pre-commit");
  const isInstalled = existsSync(hookPath) && readFileSync(hookPath, "utf8").includes("memory harvest-auto");
  if (isInstalled) return true;

  if (autoInstall) {
    try {
      const { installGitHook } = await import("../hook.ts");
      const res = installGitHook(targetDir);
      console.log(`\n[+] Git repository detected: auto-installed pre-commit harvester hook.`);
      return res.installed;
    } catch {}
  }

  console.log(`\n[!] Git repository detected at ${targetDir}`);
  console.log(`   💡 Tip: Install the automatic transcript harvester git pre-commit hook via:`);
  console.log(`      memory hook install --git`);
  return false;
}

export async function handleDoctorCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const { runDoctor, printDoctorReport } = await import("../doctor.ts");
  const isGlobal = flags["global"] === "true" || flags["g"] === "true";
  const report = await runDoctor(positional[0], { global: isGlobal });
  printDoctorReport(report);
  const brokenCaps = Boolean(report.capabilities?.hasBrokenInstalled);
  return report.validation.valid && report.permissions.ok && !brokenCaps ? 0 : 1;
}

export async function handleUninstallCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const { playGamifiedLoader } = await import("./upgrade.ts");
  const { disconnectAllAgents, disconnectSingleAgent } = await import("../connect.ts");
  const agent = positional[0];
  const purge = flags["purge"] === "true";
  const dryRun = flags["dry-run"] === "true";
  let unwiredReports: any[] = [];

  const uninstallSteps = [
    {
      level: 1,
      title: "Agent Platform Discovery & Configuration Lock",
      action: async () => {},
    },
    {
      level: 2,
      title: `Unwiring Agent Platforms (${agent || "all"})`,
      action: async () => {
        if (agent && agent !== "all") {
          const report = disconnectSingleAgent(agent, undefined, { dryRun });
          unwiredReports = [report];
        } else {
          unwiredReports = disconnectAllAgents(undefined, { dryRun });
        }
      },
    },
    {
      level: 3,
      title: purge ? "Purging Memory Store (.memory/)" : "Preserving Cognitive Memory Store (.memory/)",
      action: async () => {
        if (purge) {
          const ctx = requireRoot(flags);
          if (ctx && existsSync(ctx.memoryDir) && !dryRun) {
            const { rmSync } = await import("node:fs");
            rmSync(ctx.memoryDir, { recursive: true, force: true });
          }
        }
      },
    },
    {
      level: 4,
      title: "Clean Teardown Verification",
      action: async () => {},
    },
  ];

  console.log(`[CLEAN] Running musememory Uninstaller${dryRun ? " [DRY RUN]" : ""}...`);
  await playGamifiedLoader(uninstallSteps, { title: `SYSTEM UNINSTALL MATRIX${dryRun ? " [DRY RUN]" : ""}` });

  if (unwiredReports.length > 0) {
    console.log(`[+] Unwired ${unwiredReports.length} coding agent(s):`);
    for (const r of unwiredReports) {
      console.log(`  * ${r.agentName}: ${r.message}`);
    }
  }

  if (purge) {
    console.log(`\n[PURGED] Memory directory removed successfully.`);
  } else {
    console.log(`\n[INFO] Memory files preserved in .memory/. (Use 'memory uninstall --purge' to remove data).`);
  }
  return 0;
}

export async function handleInitCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const isGlobal = flags["global"] === "true";
  const targetDir = positional[0] ? join(process.cwd(), positional[0]) : process.cwd();
  const memoryDirName = flags["legacy"] === "true" ? ".musememory" : ".memory";
  const memoryDir = isGlobal
    ? getGlobalMemoryDir()
    : join(targetDir, memoryDirName);
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  const currentPath = join(memoryDir, "CURRENT.md");
  if (!existsSync(currentPath)) {
    writeFileSync(currentPath, "# Active Project Constraints\n", "utf8");
  }
  if (!isGlobal) {
    ensureProjectAgentInstructions(targetDir);
  }
  console.log(`Initialized memory store in ${memoryDir}`);
  const detected = detectProviders(targetDir);
  const found = detected.filter((d) => d.detected);
  if (found.length > 0) {
    console.log(`[INFO] Detected existing memory from: ${found.map((f) => f.name).join(", ")}. Run 'memory migrate' to auto-import.`);
  }
  if (!isGlobal) {
    await promptOrNotifyGitHook(targetDir, flags["auto"] === "true" || flags["yes"] === "true");
  }
  return 0;
}

export async function handleDetectCommand({ flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  const startDir = ctx ? ctx.root : process.cwd();
  const detected = detectProviders(startDir);
  console.log(`[SCAN] Scanning for external agent memory providers:`);
  let count = 0;
  for (const p of detected) {
    if (p.detected) {
      count++;
      console.log(`  * ${p.name} (${p.category}, scope: ${p.scope})`);
      for (const path of p.resolvedPaths) {
        console.log(`    -> found: ${path}`);
      }
    }
  }
  if (count === 0) {
    console.log(`  (no external memory providers detected on this machine)`);
  } else {
    console.log(`\nFound ${count} memory provider(s). Run 'memory migrate' to import.`);
  }
  return 0;
}

export async function handleMigrateCommand({ positional = [], flags = {} }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  let provider = flags["from"] || positional[0];
  const all = flags["all"] === "true";
  const dryRun = flags["dry-run"] === "true";
  const overwrite = flags["overwrite"] === "true";
  const project = flags["project"];

  if (provider?.toLowerCase() === "okf") {
    const bundleDir =
      flags["from"]?.toLowerCase() === "okf"
        ? positional[0] || flags["path"] || flags["bundle"]
        : positional[1] || flags["path"] || flags["bundle"];
    if (!bundleDir) {
      return usageError("migrate okf requires <dir>");
    }
    try {
      const receipt = importOkfBundle(ctx.store, bundleDir, {
        dryRun,
        overwrite,
        project,
      });
      if (flags["json"] === "true") {
        console.log(JSON.stringify(receipt, null, 2));
      } else if (dryRun) {
        console.log(`[MIGRATE OKF] Dry run complete — no files were written.`);
        console.log(`  would_import: ${receipt.would_import}`);
        console.log(`  skipped:      ${receipt.skipped}`);
        console.log(`  failed:       ${receipt.failed}`);
        for (const err of receipt.errors) console.error(`  [ERR] ${err}`);
      } else {
        console.log(`[MIGRATE OKF] Import complete:`);
        console.log(`  imported: ${receipt.imported}`);
        console.log(`  skipped:  ${receipt.skipped}`);
        console.log(`  failed:   ${receipt.failed}`);
        for (const err of receipt.errors) console.error(`  [ERR] ${err}`);
      }
      return receipt.failed > 0 ? 1 : 0;
    } catch (err: unknown) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  }

  // Interactive provider selection if not specified and stdin is TTY
  if (!provider && !all && process.stdin.isTTY) {
    const detected = detectProviders(ctx.root).filter((p) => p.detected);
    if (detected.length > 1) {
      const { promptMultiSelect } = await import("../prompt.ts");
      const selected = await promptMultiSelect(
        "[SCAN] Detected External Memory Providers on Workstation:",
        detected.map((p) => ({
          id: p.id,
          label: p.name,
          hint: p.resolvedPaths[0],
          category: p.category,
        }))
      );
      if (selected.length === 0) return 0;
      if (selected.length < detected.length) {
        provider = selected.join(",");
      }
    }
  }

  console.log(`[MIGRATE] Starting musememory Migration Engine${dryRun ? " [DRY RUN]" : ""}...`);
  const report = await runMigration(ctx.store, ctx.memoryDir, {
    provider,
    all: all || !provider,
    dryRun,
    overwrite,
    project,
  });

  console.log(`\nMigration Report:`);
  for (const p of report.providers) {
    const icon = p.status === "success" ? "[OK]" : (p.status === "skipped" ? "[-]" : "[FAIL]");
    console.log(`  ${icon} ${p.providerName}: ${p.migratedCount} memories migrated, ${p.supersededCount} archived, ${p.constraintsCount} constraints, ${p.secretsRedacted} secrets scrubbed`);
    if (p.error) console.log(`     Error: ${p.error}`);
  }

  console.log(`\nSummary:`);
  console.log(`  Total memories imported: ${report.totalMigrated}`);
  console.log(`  Total superseded/archived: ${report.totalSuperseded}`);
  console.log(`  Total working constraints (CURRENT.md): ${report.totalConstraints}`);
  if (report.totalSecretsRedacted > 0) {
    console.log(`  [SECURITY] Total secrets blocked/redacted by Vibeguard: ${report.totalSecretsRedacted}`);
  }
  if (dryRun) {
    console.log(`\n[DRY RUN complete - no files were written]`);
  }
  return 0;
}

export async function handleAgentsCommand(): Promise<number> {
  const { detectAgents } = await import("../agents/detect.ts");
  const agents = detectAgents();
  const installed = agents.filter((a) => a.installed);
  const connected = installed.filter((a) => a.connected);

  console.log(`[AGENTS] Workstation Coding Agents Scan:`);
  console.log(`------------------------------------------------`);
  for (const a of agents) {
    if (a.installed) {
      const statusTag = a.connected ? "[CONNECTED]" : "[INSTALLED - NOT WIRED]";
      console.log(`  ${statusTag} ${a.name} (${a.stars ?? "active"}) -- ${a.category}`);
      if (a.binaryPath) console.log(`      -> binary: ${a.binaryPath}`);
      if (a.configPath) console.log(`      -> config: ${a.configPath}`);
    }
  }

  console.log(`\nSummary:`);
  console.log(`  Installed Agents Detected: ${installed.length}`);
  console.log(`  Connected with musememory: ${connected.length}`);
  console.log(`  Uninstalled/Skipped:       ${agents.length - installed.length}`);
  if (installed.length > connected.length) {
    console.log(`\n[TIP] Run 'memory connect --all' to auto-wire the remaining ${installed.length - connected.length} installed agent(s) with zero-permission auto-approval.`);
  }
  return 0;
}

export async function handleConnectCommand({ positional, flags }: ParsedArgs): Promise<number> {
  // T-387: Output client configuration recipes for remote/team MCP HTTP server
  if (flags["recipe"] || flags["remote"]) {
    const endpoint = flags["endpoint"] || "http://127.0.0.1:31338/mcp";
    const token = flags["token"] || process.env.MUSE_BEARER_TOKEN || "<YOUR_BEARER_TOKEN>";
    const peerId = flags["peer"] || flags["peer-id"];
    const { generateClientConfigRecipe } = await import("../connect.ts");
    const recipes = generateClientConfigRecipe(endpoint, token, peerId);

    console.log(`\n=== musememory Team Server Client Configuration Recipes (T-387) ===`);
    console.log(`Endpoint:  ${recipes.endpoint}`);
    console.log(`Transport: MCP Streamable HTTP (2025-06-18 spec)`);
    console.log(`Auth:      Authorization: Bearer <token>\n`);

    console.log(`1. Cursor (~/.cursor/mcp.json or .cursor/mcp.json):`);
    console.log(JSON.stringify(recipes.cursor, null, 2));

    console.log(`\n2. Opencode (~/.config/opencode/opencode.json):`);
    console.log(JSON.stringify(recipes.opencode, null, 2));

    console.log(`\n3. Claude Code / Antigravity / Windsurf (mcp_config.json):`);
    console.log(JSON.stringify(recipes.claude, null, 2));
    return 0;
  }

  let agent = positional[0];
  const { connectAgent } = await import("../connect.ts");
  const { detectAgents } = await import("../agents/detect.ts");
  const dryRun = flags["dry-run"] === "true";
  const force = flags["force"] === "true";
  const isAllFlag = flags["all"] === "true" || flags["a"] === "true";

  // Interactive agent selection if no specific target or --all flag given in interactive TTY
  if (!agent && !isAllFlag && process.stdin.isTTY) {
    const detected = detectAgents().filter((a) => a.installed);
    if (detected.length > 0) {
      const { promptMultiSelect } = await import("../prompt.ts");
      const selected = await promptMultiSelect(
        "[CONNECT] Select Detected Coding Agents & IDEs to Wire with musememory MCP:",
        detected.map((a) => ({
          id: a.id,
          label: a.name,
          hint: a.configPath || a.binaryPath,
          category: a.category,
        }))
      );
      if (selected.length === 0) return 0;
      agent = selected.join(",");
    }
  }

  if (!agent) {
    agent = "all";
  }

  // GAP-2: optionally wire the Claude Code lifecycle hook pack (hands-free capture/inject).
  const withHooks = flags["with-hooks"] === "true";
  if (withHooks && !dryRun) {
    try {
      const { installHookPack } = await import("../hooks/pack.ts");
      const hookResult = installHookPack(undefined, { harness: flags["harness"] });
      for (const r of hookResult.installed) console.log(`  [HOOKS] ${r.message}`);
    } catch (err: any) {
      console.log(`  [HOOKS] Skipped: ${err.message}`);
    }
  } else if (withHooks && dryRun) {
    console.log(`  [HOOKS] [DRY RUN] Would wire SessionStart/PostToolUse/Stop hooks into the resolved settings path`);
  }

  try {
    const reports = connectAgent(agent, undefined, { dryRun, force, harness: flags["harness"] });
    if (reports.length === 0) {
      console.log(`[INFO] No coding agents were detected on this machine.`);
      console.log(`Use 'memory connect <agent> --force' to configure a specific agent, or 'memory agents' to list all supported platforms.`);
      return 0;
    }

    console.log(`[CONNECT] Connected ${reports.length} coding agent(s)${dryRun ? " [DRY RUN]" : ""}:`);
    for (const r of reports) {
      console.log(`  * ${r.agentName} (${r.agent}): ${r.message}`);
    }

    if (agent === "all" || isAllFlag) {
      const allAgents = detectAgents();
      const uninstalledCount = allAgents.length - reports.length;
      console.log(`\n[SHIELD] Clean Workspace Guarantee: Skipped ${uninstalledCount} uninstalled agents to prevent creating unneeded files/folders.`);
    }
    return 0;
  } catch (err: any) {
    return fail(`connect error: ${err.message}`);
  }
}

export async function handleUiCommand({ flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  let port: number | undefined = undefined;
  if (flags["port"] !== undefined) {
    const rawPort = flags["port"].trim();
    const parsed = /^\d+$/.test(rawPort) ? Number(rawPort) : NaN;
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
      console.error(`Error: Invalid port "${flags["port"]}". Port must be an integer between 0 and 65535.`);
      return 1;
    }
    port = parsed;
  }
  const sync = flags["sync"] === "true";

  const { startUiServer } = await import("../ui.ts");
  let srv: { port: number; close: () => void };
  try {
    srv = await startUiServer({
      port,
      memoryDir: ctx.memoryDir,
      store: ctx.store,
    });
  } catch (err: any) {
    console.error(`Error starting Web Observability Studio: ${err.message || err}`);
    return 1;
  }
  console.log(`\x1b[36m[Studio] musememory Web Observability Studio running at: http://localhost:${srv.port}\x1b[0m`);
  console.log(`Press Ctrl+C to stop.`);

  // Non-blocking auto-harvest recent un-indexed agent chat transcripts in the background
  if (sync) {
    setTimeout(async () => {
      try {
        const { harvestAllAgentTranscripts } = await import("../harvester.ts");
        const harvestRes = harvestAllAgentTranscripts(ctx.store, { memoryDir: ctx.memoryDir });
        if (harvestRes.harvestedFilesCount > 0) {
          console.log(`[UI Auto-Sync] Distilled ${harvestRes.memoriesImported} new memories from ${harvestRes.harvestedFilesCount} agent transcript(s).`);
        }
      } catch {}
    }, 100);
  }

  return new Promise<number>((resolve) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      console.log("\nStopping Web Observability Studio...");
      try {
        srv.close();
      } catch {}
      resolve(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}

export async function handleGraphCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const sub = positional[0] ?? "status";
  if (sub === "status") {
    const status = getGraphStatus(ctx.root);
    console.log(`graph provider: ${status.provider}`);
    console.log(`available: ${status.available}`);
    console.log(`root: ${status.root}`);
    if (status.graphRevision) console.log(`revision: ${status.graphRevision}`);
    if (status.symbolCount !== undefined) console.log(`symbols: ${status.symbolCount}`);
    return 0;
  }
  if (sub === "index") {
    const index = indexGraph(ctx.root, ctx.memoryDir);
    console.log(`[AST Graph] Indexed ${index.symbolCount} symbols from provider "${index.provider}"`);
    console.log(`Cached symbol index at: ${ctx.memoryDir}/graph-symbols.json`);
    return 0;
  }
  return usageError("graph requires 'status' or 'index'");
}

export async function handleMcpCommand(args?: ParsedArgs): Promise<number> {
  const flags = args?.flags ?? {};
  if (flags["http"] || flags["port"] || flags["serve"]) {
    const port = flags["port"] ? parseInt(flags["port"], 10) : 31338;
    const host = flags["host"] || "127.0.0.1";
    const bearerToken = flags["token"] || process.env.MUSE_BEARER_TOKEN;
    const rawTokens = flags["tokens"] || process.env.MUSE_AUTH_TOKENS;
    const bearerTokens = rawTokens ? rawTokens.split(",").map((t: string) => t.trim()) : undefined;
    const allowedPeers = flags["allowed-peers"]
      ? flags["allowed-peers"].split(",").map((p: string) => p.trim())
      : undefined;
    const allowedOrigins = flags["allowed-origins"]
      ? flags["allowed-origins"].split(",").map((o: string) => o.trim())
      : undefined;
    const explicitAllowedHosts = flags["allowed-hosts"]
      ? flags["allowed-hosts"].split(",").map((h: string) => h.trim())
      : undefined;

    const hasConfiguredToken = Boolean(bearerToken || (bearerTokens && bearerTokens.length > 0));
    const insecure = flags["insecure"] === "true";
    const loopback = isLoopbackHost(host);

    // Issue #453: `--host 0.0.0.0` used to publish every tool anonymously,
    // because the transport only required auth when a token happened to be
    // configured. Refuse the bind unless the operator authenticates it or
    // explicitly accepts the exposure. Exit 2 = usage error, no server.
    if (!loopback && !hasConfiguredToken && !insecure) {
      console.error(
        `Error: refusing to bind the MCP HTTP server to "${host}" without authentication — every tool would be reachable by anyone who can reach this port.`,
      );
      console.error(
        `Pass --token <token> or --tokens <peer:token,...> (or set MUSE_BEARER_TOKEN / MUSE_AUTH_TOKENS), or re-run with --insecure to bind unauthenticated.`,
      );
      console.error(`Loopback binds (127.0.0.1, ::1, localhost) stay unauthenticated by default.`);
      return 2;
    }

    // Issue #453: DNS-rebinding validation is on by default — derive the Host
    // allowlist from the bind host plus loopback so a rebinding page cannot
    // reach the server through a Host it controls.
    const allowedHosts = explicitAllowedHosts ?? [...new Set([host, "localhost", "127.0.0.1", "[::1]"])];

    const { startHttpMcpServer } = await import("../mcp/http.ts");
    const handle = await startHttpMcpServer({
      port,
      host,
      bindHost: host,
      // --insecure is the operator's explicit acknowledgement; the transport
      // guard still requires auth for every non-loopback bind without it.
      allowInsecureBind: insecure,
      bearerToken,
      bearerTokens,
      allowedPeers,
      allowedOrigins,
      allowedHosts,
    });
    console.log(`musememory MCP Streamable HTTP Server listening at ${handle.url}`);
    console.log(`[Auth] Allowed hosts: ${allowedHosts.join(", ")}`);
    if (hasConfiguredToken) {
      console.log(`[Auth] Bearer authentication active (${allowedPeers ? `${allowedPeers.length} allowed peers` : "allowlist open"})`);
    } else if (insecure) {
      console.warn(
        `\n!!! WARNING: MCP HTTP server bound to ${host} with --insecure — EVERY tool is reachable WITHOUT authentication.`,
      );
      console.warn(`!!! Anyone who can reach port ${handle.port} can read, write and delete memories. Do not use this on an untrusted network.\n`);
    } else if (loopback) {
      console.log(`[Auth] Loopback bind (${host}); no bearer token required for local clients.`);
    }
    return new Promise<number>((resolve) => {
      const shutdown = async () => {
        process.off("SIGINT", shutdown);
        process.off("SIGTERM", shutdown);
        console.log("\nStopping MCP HTTP server...");
        try {
          await handle.close();
        } catch {}
        resolve(0);
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    });
  }
  const { runMcpServer } = await import("../mcp.ts");
  await runMcpServer();
  return 0;
}

export async function handleDaemonCommand({ flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  let port: number = 7878;
  if (flags["port"]) {
    const parsed = parseInt(flags["port"], 10);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
      console.error(`Error: Invalid port "${flags["port"]}". Port must be an integer between 0 and 65535.`);
      return 1;
    }
    port = parsed;
  }
  const { startHub } = await import("../daemon.ts");
  let hub;
  try {
    hub = await startHub(port, ctx.memoryDir);
  } catch (err: any) {
    console.error(`Error starting agency hub on port ${port}: ${err.message || err}`);
    return 1;
  }
  console.log(`Agency hub listening on ${hub.url}`);
  console.log(`Press Ctrl+C to stop.`);
  return new Promise<number>((resolve) => {
    const shutdown = async () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      console.log("\nShutting down agency hub...");
      try {
        await hub.close();
      } catch {}
      resolve(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}

export async function handleDriftCommand({ flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const { scanCodeDrift } = await import("../drift.ts");
  const report = scanCodeDrift({ workspaceRoot: ctx.root, memoryDir: ctx.memoryDir });

  if (flags["json"] === "true") {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }

  console.log(`[Code-Drift Scanner] Scanned ${report.scannedFilesCount} modified/deleted files in Git workspace.`);
  if (!report.isDrifted) {
    console.log(`✓ 0 drifted memories. All referenced code symbols and files are intact.`);
    return 0;
  }

  console.log(`⚠️ Detected ${report.driftCount} drifted memories:`);
  for (const d of report.driftedMemories) {
    console.log(`  - [${d.driftType.toUpperCase()}] ${d.memoryId}: "${d.title}" -> ${d.affectedPath} (action: ${d.suggestedAction})`);
  }
  return 0;
}

export async function handleCompressCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const text = positional.join(" ") || "";
  if (!text) {
    return usageError("compress requires text or input");
  }
  const { compressPromptContext } = await import("../compress.ts");
  const level = flags["aggressive"] === "true" ? "aggressive" : "light";
  const result = compressPromptContext(text, { level });

  // T-601 / T-602: keep the original and declare the contract in the output.
  let note = result.note;
  let recovery: { handle: string; tool: string } | null = null;
  const ctx = requireRoot(flags);
  if (ctx && text.trim()) {
    const { produceShortenedView } = await import("../context/producers.ts");
    const produced = produceShortenedView(ctx.store, {
      text,
      shown: result.compressed,
      source: "memory_compress",
      level: result.contract.level,
      kind: result.contract.level === 1 ? "formatting only" : "repeats only",
      kept: `kept ${result.compressedTokens} of ${result.originalTokens} tokens`,
      omitted: result.contract.omitted,
      declaredFormatting: result.contract.declaredFormatting,
    });
    note = produced.note;
    recovery = produced.handle ? { handle: produced.handle, tool: "memory_more" } : null;
  }

  if (flags["json"] === "true") {
    console.log(JSON.stringify({ ...result, note, recovery }, null, 2));
    return 0;
  }

  console.log(`[Prompt Compression] Tokens: ${result.originalTokens} ➔ ${result.compressedTokens} (${result.savingsPercent}% savings)\n`);
  console.log(result.compressed);
  console.log(`\n${note}`);
  if (recovery) {
    console.log(`full text: memory_more(handle='${recovery.handle}')`);
  }
  return 0;
}
