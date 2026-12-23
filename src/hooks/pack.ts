import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { ensurePrivateDirSync, writePrivateFileSync } from "../permissions.ts";
import { join, dirname, basename } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { findProjectRoot } from "../root.ts";
import { openStore, type Store } from "../store.ts";
import { parseCurrentFile } from "../governor.ts";
import { rankAndRetrieveMemories } from "../retrieval/ranking.ts";
import { queryContext } from "../retrieval.ts";
import { isTrivialQuery } from "../orchestrator/trivial_gate.ts";
import { recordObservation, listObservations } from "../learning/observation.ts";
import { preflightContext } from "./preflight.ts";
import { evaluateCommandPreflight, formatCommandPreflight } from "./command_guard.ts";
import { sanitizeContextForAgent } from "../security/context_sanitizer.ts";
import { sanitizeMemoryContextContent, wrapMemoryContext } from "../security/fencing.ts";
import { redactSecrets, scanSecrets } from "../secrets.ts";
import { distillObservationsToCandidates } from "../learning/distill.ts";
import { recordAuditEvent } from "../audit.ts";
import {
  getSettings,
  getProjectSettings,
  setSettings,
  setProjectSettings,
  resolveAutoSaveState,
  type AutoSaveState,
} from "../settings.ts";

/**
 * Claude Code Hook Pack (GAP-2)
 *
 * Wires musememory into Claude Code's lifecycle hooks so memory is hands-free:
 *  - SessionStart: injects a budgeted context block (constraints + top memories)
 *    into the session before the agent's first turn.
 *  - PostToolUse:  captures every tool result as an ephemeral observation
 *    (Vibeguard-scanned) for later distillation.
 *  - Stop:         distills the session's observations into candidate memories
 *    and writes an audit record, so nothing learned is lost.
 *
 * Hook commands: `memory hooks session-start` / `post-tool-use` / `stop`.
 * Every handler is fail-open: a memory failure must never break a coding
 * session, so errors go to stderr and the process still exits 0.
 *
 * The entry shape below is Claude Code's hook format, but the install target is
 * harness-independent by default — see {@link resolveHookSettingsPath}.
 */

export type MuseHookEvent = "SessionStart" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "Stop";

export interface HookPackReport {
  event: MuseHookEvent;
  wired: boolean;
  command: string;
  message: string;
}

const HOOK_COMMANDS: Record<MuseHookEvent, string> = {
  SessionStart: "memory hooks session-start",
  UserPromptSubmit: "memory hooks user-prompt-submit",
  PreToolUse: "memory hooks pre-tool-use",
  PostToolUse: "memory hooks post-tool-use",
  Stop: "memory hooks stop",
};

const HOOK_EVENTS: MuseHookEvent[] = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"];

/** Timeout so a hung memory command can never stall the agent loop. */
const HOOK_TIMEOUT_SECONDS = 10;

/** Builds the Claude Code hook entry for one event. */
export function buildHookEntry(event: MuseHookEvent): Record<string, any> {
  const entry: Record<string, any> = {
    type: "command",
    command: HOOK_COMMANDS[event],
    timeout: HOOK_TIMEOUT_SECONDS,
  };
  // Claude Code's PreToolUse entries are matcher-scoped; pre-flight only makes
  // sense when a file is about to be edited.
  if (event === "PreToolUse") entry.matcher = "Edit|Write|MultiEdit|NotebookEdit";
  return entry;
}

export interface HookPackOptions {
  dryRun?: boolean;
  /** Explicit target file. Wins over every other rule. */
  settingsPath?: string;
  /** Explicit harness opt-in. The ONLY way to reach a harness-specific path. */
  harness?: string;
}

/**
 * Harnesses with a documented hooks settings file, as `<home>`-relative paths.
 * Claude Code is the only hook-capable harness musememory knows; every other
 * agent opts in with an explicit `settingsPath`.
 */
const HARNESS_HOOK_PATHS: Record<string, string> = {
  claude: ".claude/settings.json",
  "claude-code": ".claude/settings.json",
};

/** True for a path inside the global-standard `.agents/` layout. */
function isGlobalStandardPath(path: string): boolean {
  return /(^|[\\/])\.agents[\\/]/.test(path);
}

/**
 * Resolution order (constitution R1 — never create or touch `~/.claude/`
 * unprompted, and stay harness-independent by default):
 *
 *  1. explicit `settingsPath`
 *  2. explicit `harness` opt-in (the only path to `~/.claude/settings.json`)
 *  3. global standard — project `<root>/.agents/hooks.json` when a `.agents/`
 *     directory exists in the project, otherwise `~/.agents/hooks.json`
 *
 * A harness path is never auto-selected: a pre-existing `~/.claude/settings.json`
 * does not opt the user in.
 */
function resolveHookSettingsPath(
  home: string = homedir(),
  options: HookPackOptions = {},
): string {
  if (options.settingsPath) return options.settingsPath;

  if (options.harness) {
    const key = options.harness.toLowerCase().trim();
    const rel = HARNESS_HOOK_PATHS[key];
    if (!rel) {
      throw new Error(
        `Unknown harness '${options.harness}'. Hook-capable harnesses: ${[...new Set(Object.values(HARNESS_HOOK_PATHS))].join(", ")}. Pass settingsPath for any other target.`,
      );
    }
    return join(home, ...rel.split("/"));
  }

  const projectRoot = findProjectRoot(process.cwd()).root;
  if (projectRoot && existsSync(join(projectRoot, ".agents"))) {
    return join(projectRoot, ".agents", "hooks.json");
  }
  return join(home, ".agents", "hooks.json");
}

/**
 * Installs the musememory hook pack into the resolved settings file, merging with
 * any existing hooks and replacing only musememory-owned entries (idempotent).
 * See {@link resolveHookSettingsPath} for the target resolution order.
 */
export function installHookPack(
  home: string = homedir(),
  options: HookPackOptions = {},
): { settingsPath: string; installed: HookPackReport[]; alreadyPresent: boolean } {
  const settingsPath = resolveHookSettingsPath(home, options);
  const installed: HookPackReport[] = [];
  let alreadyPresent = false;

  // Only the `.agents/` layout is created on demand; any other target must
  // already exist on disk (never fabricate a harness directory).
  if (!options.dryRun && !isGlobalStandardPath(settingsPath) && !existsSync(dirname(settingsPath))) {
    throw new Error(
      `Settings directory not found at ${dirname(settingsPath)}. Install the harness first, or pass settingsPath explicitly.`,
    );
  }

  const settings = existsSync(settingsPath) ? safeReadJson(settingsPath) : {};
  if (!settings.hooks || typeof settings.hooks !== "object") settings.hooks = {};
  const hooks = settings.hooks;

  for (const event of HOOK_EVENTS) {
    const entry = buildHookEntry(event);
    const existing = Array.isArray(hooks[event]) ? hooks[event] : [];

    const museEntryIdx = existing.findIndex(
      (h: any) => typeof h?.command === "string" && h.command.includes("memory hooks"),
    );
    if (museEntryIdx >= 0) {
      alreadyPresent = true;
      existing[museEntryIdx] = { ...existing[museEntryIdx], ...entry };
    } else {
      existing.push(entry);
    }

    hooks[event] = existing;
    installed.push({
      event,
      wired: true,
      command: entry.command,
      message:
        museEntryIdx >= 0
          ? `Updated existing musememory ${event} hook`
          : `Wired ${event} hook: ${entry.command}`,
    });
  }

  if (!options.dryRun) safeWriteJson(settingsPath, settings);

  return { settingsPath, installed, alreadyPresent };
}

/**
 * Removes musememory-owned hook entries from the resolved settings file, using the
 * same resolution order as {@link installHookPack}. Only entries whose command
 * includes "memory hooks" are touched.
 */
export function uninstallHookPack(
  home: string = homedir(),
  options: HookPackOptions = {},
): { settingsPath: string; removed: MuseHookEvent[] } {
  const settingsPath = resolveHookSettingsPath(home, options);
  const removed: MuseHookEvent[] = [];

  if (!existsSync(settingsPath)) return { settingsPath, removed };

  const settings = safeReadJson(settingsPath);
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== "object") return { settingsPath, removed };

  for (const event of HOOK_EVENTS) {
    const existing = Array.isArray(hooks[event]) ? hooks[event] : [];
    const filtered = existing.filter(
      (h: any) => !(typeof h?.command === "string" && h.command.includes("memory hooks")),
    );
    if (filtered.length !== existing.length) {
      removed.push(event);
      if (filtered.length === 0) delete hooks[event];
      else hooks[event] = filtered;
    }
  }

  if (Object.keys(hooks).length === 0) delete settings.hooks;
  if (!options.dryRun && removed.length > 0) safeWriteJson(settingsPath, settings);

  return { settingsPath, removed };
}

// ─── Hook payload engines (invoked by the CLI `memory hooks *` commands) ────

interface HookStdinPayload {
  session_id?: string;
  cwd?: string;
  prompt?: string;
  user_prompt?: string;
  message?: string;
  tool_name?: string;
  tool_response?: string;
  tool_input?: Record<string, any>;
}

function readStdinJson(): HookStdinPayload {
  try {
    if (process.stdin.isTTY) return {};
    const raw = readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/** Resolves the muse root from the hook's cwd; null when this isn't a muse workspace. */
function resolveHookContext(cwd?: string): { root: string; memoryDir: string; store: Store; project: string } | null {
  const startDir = cwd || process.cwd();
  const found = findProjectRoot(startDir);
  if (!found.root || !found.memoryDirName) return null;
  const root = found.root;
  const memoryDir = join(root, found.memoryDirName);
  return {
    root,
    memoryDir,
    store: openStore(memoryDir),
    project: basename(root) || "default",
  };
}

/** Fail-open: log to stderr, never throw. The CLI wrapper exits 0 regardless. */
function failOpen(scope: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[muse hooks] ${scope} (non-blocking): ${msg}`);
}

/**
 * Strips/neutralizes <muse-memory>, <memory-context> delimiters and pseudo-system
 * instruction tags so malicious memory content cannot break out of prompt context blocks (T-388, T-508).
 */
export function sanitizeHookContextBlock(text: string): string {
  if (!text) return "";
  return text
    .replace(/<\/muse-memory>/gi, "[/muse-memory]")
    .replace(/<muse-memory(?:\s+[^>]*)?>/gi, "[muse-memory]")
    .replace(/<\/memory-context>/gi, "[/memory-context]")
    .replace(/<memory-context(?:\s+[^>]*)?>/gi, "[memory-context]")
    .replace(/<\/?instructions?(?:\s+[^>]*)?>/gi, "")
    .replace(/<\/?(?:system-message|system)(?:\s+[^>]*)?>/gi, "");
}

/**
 * T-508: UserPromptSubmit hook — injects top relevant hits inside a fenced
 * `<memory-context>` block with injection markup stripped/escaped. Skips
 * trivial prompts (greetings, acknowledgments, empty prompts).
 */
export function runUserPromptSubmitHook(stdinOverride?: HookStdinPayload): void {
  try {
    const payload = stdinOverride ?? readStdinJson();
    const promptText = String(payload.prompt ?? payload.user_prompt ?? payload.message ?? "").trim();
    if (!promptText || isTrivialQuery(promptText)) return;

    const ctx = resolveHookContext(payload.cwd);
    if (!ctx) return;

    const res = queryContext(ctx.store, promptText, {
      limit: 5,
      tokenBudget: 1000,
      project: ctx.project,
      recordAccess: false,
      syncConstraints: false,
    });
    if (res.results.length === 0) return;

    const lines = res.results.map((r) => {
      const typeLabel = sanitizeMemoryContextContent(r.entry.type ?? "memory", 64);
      const title = sanitizeMemoryContextContent(r.entry.title, 200);
      const content = sanitizeMemoryContextContent(r.entry.content.slice(0, 240), 480);
      return `- [${typeLabel}] ${title}: ${content}`;
    });

    process.stdout.write(wrapMemoryContext(lines.join("\n")) + "\n");
  } catch (err) {
    failOpen("user-prompt-submit", err);
  }
}

export interface AutoSaveConsentOptions {
  isTTY?: boolean;
  project?: string;
  promptFn?: (question: string) => Promise<string> | string;
}

export interface AutoSaveConsentResult {
  state: AutoSaveState;
  changed: boolean;
  reason: "tty_accepted" | "tty_declined" | "non_tty" | "env_disabled";
}

async function askTtyQuestion(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await new Promise<string>((resolve) => {
      rl.question(question, (answer) => resolve(answer));
    });
  } finally {
    rl.close();
  }
}

/**
 * T-508: Interactive TTY-only consent prompt for `autoSave`.
 * Non-TTY sessions NEVER flip `autoSave` to `true`; `MUSE_AUTO_SAVE=0`
 * overrides any repo config and keeps auto-save disabled.
 */
export async function promptAutoSaveConsent(
  memoryDir: string,
  options: AutoSaveConsentOptions = {},
): Promise<AutoSaveConsentResult> {
  const current = resolveAutoSaveState(memoryDir, options.project);
  if (current.envDisabled) {
    return { state: false, changed: false, reason: "env_disabled" };
  }

  const interactive = options.isTTY ?? (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY));
  if (!interactive) {
    return { state: current.effective, changed: false, reason: "non_tty" };
  }

  const promptFn = options.promptFn ?? askTtyQuestion;
  const answer = String(await promptFn("Enable automatic memory saving in hooks? [y/N]: ")).trim().toLowerCase();
  const granted = answer === "y" || answer === "yes";
  const currentHooks = getSettings(memoryDir).hooks ?? { autoSave: "pending" };

  if (options.project) {
    setProjectSettings(memoryDir, options.project, {
      hooks: { ...currentHooks, autoSave: granted },
    });
  } else {
    setSettings(memoryDir, {
      hooks: { ...currentHooks, autoSave: granted },
    });
  }

  return {
    state: granted,
    changed: granted !== current.configured,
    reason: granted ? "tty_accepted" : "tty_declined",
  };
}

/** SessionStart: emit a compact context block on stdout; Claude Code feeds it into the session. */
export async function runSessionStartHook(): Promise<void> {
  try {
    const payload = readStdinJson();
    const ctx = resolveHookContext(payload.cwd);
    if (!ctx) return; // not a muse workspace — stay silent

    const current = parseCurrentFile(ctx.memoryDir);
    const ranked = await rankAndRetrieveMemories(
      ctx.store,
      "session orientation: constraints architecture decisions",
      { limit: 5, tokenBudget: 1200 },
    );

    const lines: string[] = ["<muse-memory>"];
    if (current.constraints.length > 0) {
      lines.push("## Active constraints");
      for (const c of current.constraints.slice(0, 5)) {
        lines.push(`- ${sanitizeHookContextBlock(c)}`);
      }
    }
    if (ranked.length > 0) {
      lines.push("", "## Relevant memories");
      for (const r of ranked) {
        const title = sanitizeHookContextBlock(r.entry.title);
        const content = sanitizeHookContextBlock(r.entry.content.slice(0, 160));
        lines.push(`- [${r.entry.type}] ${title}: ${content}`);
      }
    }
    lines.push("</muse-memory>", "");
    process.stdout.write(lines.join("\n"));
  } catch (err) {
    failOpen("session-start", err);
  }
}

/**
 * PreToolUse: read-only speculative pre-flight for the file about to be edited.
 * Emits anchored invariants + a risk line as additional context; never writes.
 */
export function runPreToolUseHook(): void {
  try {
    const payload = readStdinJson();
    const ctx = resolveHookContext(payload.cwd);
    if (!ctx) return;
    const input = payload.tool_input ?? {};
    // T-621: pre-run command guard for shell tool invocations.
    if (typeof input.command === "string" && input.command.trim().length > 0) {
      const guard = evaluateCommandPreflight(ctx.store, input.command, { agent: "hook:pre-tool-use" });
      if (guard.decision === "allow" && !guard.timedOut) return;
      const output = {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          ...(guard.decision === "deny" ? { permissionDecision: "deny" } : {}),
          additionalContext: sanitizeContextForAgent(formatCommandPreflight(guard), 1200),
        },
      };
      process.stdout.write(JSON.stringify(output));
      return;
    }
    const rawPath = input.file_path ?? input.filePath ?? input.path;
    const files = typeof rawPath === "string" ? [rawPath] : undefined;
    const result = preflightContext(ctx.store, {
      files,
      project: ctx.project,
      cwd: payload.cwd,
    });

    const lines: string[] = [
      "<muse-memory>",
      `Pre-flight: risk ${result.risk.level} (${result.risk.score}/100) · ${result.files.length} file(s)`,
    ];
    if (result.anchors.length > 0) {
      lines.push("", "## Anchored invariants");
      for (const anchor of result.anchors.slice(0, 5)) {
        lines.push(`- [${anchor.entry.type}] ${sanitizeContextForAgent(anchor.entry.title, 200)}: ${sanitizeContextForAgent(anchor.entry.content.slice(0, 160), 400)}`);
      }
    }
    if (result.context.markdown.trim()) lines.push("", sanitizeContextForAgent(result.context.markdown));
    lines.push("</muse-memory>", "");

    const output = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: lines.join("\n"),
      },
    };
    process.stdout.write(JSON.stringify(output));
  } catch (err) {
    failOpen("pre-tool-use", err);
  }
}

export const POST_TOOL_NARRATION_DEDUP_TTL_MS = 10_000;

export interface PostToolUseOptions {
  dedupTtlMs?: number;
  nowMs?: number;
}

function buildPostToolNarrationLine(payload: HookStdinPayload): string {
  const toolName = String(payload.tool_name ?? "tool").replace(/[\r\n]+/g, " ").trim() || "tool";
  const input = payload.tool_input ?? {};
  const inputHint =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.filePath === "string"
      ? input.filePath
      : typeof input.path === "string"
      ? input.path
      : typeof input.command === "string"
      ? input.command
      : "";
  const responseLine = String(payload.tool_response ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? "";

  const rawDetail = (inputHint || responseLine).replace(/[\r\n\t]+/g, " ").trim().slice(0, 120);
  const redactedDetail = redactSecrets(sanitizeHookContextContentForLine(rawDetail));
  const safeDetail = scanSecrets(redactedDetail).length > 0 ? "[redacted]" : redactedDetail;
  const line = safeDetail ? `[muse] ${toolName}: ${safeDetail}` : `[muse] ${toolName} completed`;
  const finalRedacted = redactSecrets(line);
  return scanSecrets(finalRedacted).length > 0 ? `[muse] ${toolName}: [redacted]` : finalRedacted;
}

function sanitizeHookContextContentForLine(text: string): string {
  return sanitizeHookContextBlock(text).replace(/[\r\n]+/g, " ").trim();
}

function shouldEmitPostToolNarration(
  memoryDir: string,
  dedupKey: string,
  ttlMs: number,
  nowMs: number,
): boolean {
  const lockPath = join(memoryDir, ".post_tool_narration.lock.json");
  let entries: Record<string, number> = {};
  if (existsSync(lockPath)) {
    try {
      const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as { entries?: Record<string, number> };
      if (parsed?.entries && typeof parsed.entries === "object") {
        for (const [k, ts] of Object.entries(parsed.entries)) {
          if (typeof ts === "number" && Number.isFinite(ts) && nowMs - ts < ttlMs) {
            entries[k] = ts;
          }
        }
      }
    } catch {
      entries = {};
    }
  }

  const prevTs = entries[dedupKey];
  if (typeof prevTs === "number" && nowMs - prevTs < ttlMs) {
    return false;
  }

  entries[dedupKey] = nowMs;
  try {
    ensurePrivateDirSync(memoryDir);
    const tmpPath = `${lockPath}.${process.pid}.tmp`;
    writePrivateFileSync(tmpPath, JSON.stringify({ entries }), { encoding: "utf8" });
    renameSync(tmpPath, lockPath);
  } catch {
    // Fail-open: lockfile write error must never block the turn
  }
  return true;
}

/** PostToolUse: capture the tool result as an ephemeral, Vibeguard-scanned observation (including tool_name and session_id metadata). */
export function runPostToolUseHook(stdinOverride?: HookStdinPayload, options: PostToolUseOptions = {}): void {
  try {
    const payload = stdinOverride ?? readStdinJson();
    if (!payload.tool_name || !payload.tool_response) return;
    const ctx = resolveHookContext(payload.cwd);
    if (!ctx) return;

    const settings = getProjectSettings(ctx.memoryDir, ctx.project);
    if (settings.hooks?.postToolUseNarration === true) {
      const summary = buildPostToolNarrationLine(payload);
      const envTtl = Number(process.env.MUSE_POST_TOOL_NARRATION_TTL_MS);
      const ttlMs =
        options.dedupTtlMs !== undefined
          ? options.dedupTtlMs
          : Number.isFinite(envTtl) && envTtl > 0
          ? envTtl
          : POST_TOOL_NARRATION_DEDUP_TTL_MS;
      const nowMs = options.nowMs ?? Date.now();
      const dedupKey = createHash("sha256")
        .update(`${payload.session_id ?? ""}|${payload.tool_name}|${summary}`, "utf8")
        .digest("hex");
      if (shouldEmitPostToolNarration(ctx.memoryDir, dedupKey, ttlMs, nowMs)) {
        process.stdout.write(JSON.stringify({ systemMessage: summary }) + "\n");
      }
    }

    const autoSave = resolveAutoSaveState(ctx.memoryDir, ctx.project);
    if (!autoSave.allowed) return;

    recordObservation(ctx.store, {
      source: "tool",
      project: ctx.project,
      raw: String(payload.tool_response).slice(0, 4000),
      summary: `${payload.tool_name} result`,
      metadata: { tool: payload.tool_name, session_id: payload.session_id },
    });
  } catch (err) {
    failOpen("post-tool-use", err);
  }
}

/** Stop: distill the session's unprocessed observations into candidate memories. */
export function runStopHook(stdinOverride?: HookStdinPayload): void {
  try {
    const payload = stdinOverride ?? readStdinJson();
    const ctx = resolveHookContext(payload.cwd);
    if (!ctx) return;

    const autoSave = resolveAutoSaveState(ctx.memoryDir, ctx.project);
    if (!autoSave.allowed) return;

    const unprocessed = listObservations(ctx.store, { processed: false, project: ctx.project });
    if (unprocessed.length === 0) return;

    const result = distillObservationsToCandidates(ctx.store, ctx.project);

    recordAuditEvent(ctx.memoryDir, {
      operation: "observation",
      entry_id: payload.session_id || "session",
      actor: "hook:stop",
      reason: `Distilled ${result.proposedCandidates.length} candidate(s) and ${result.negativeLessons.length} negative lesson(s) from ${unprocessed.length} observation(s)`,
    });
  } catch (err) {
    failOpen("stop", err);
  }
}

// ─── Shared JSON helpers ─────────────────────────────────────────────────────

function safeReadJson(path: string): Record<string, any> {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

function safeWriteJson(path: string, data: Record<string, any>): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n", "utf8");
}
