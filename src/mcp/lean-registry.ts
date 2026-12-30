/**
 * Lean 12-tool read/write-separated MCP registry.
 *
 * Consolidates 130 historical MCP tools into 12 strictly safety-separated tools:
 *   - 7 pure read-only (`readOnlyHint: true`, auto-approvable)
 *   - 4 non-destructive write (`readOnlyHint: false, destructiveHint: false`)
 *   - 1 destructive (`destructiveHint: true`, isolated for host gating)
 *
 * Every action delegates directly into the existing domain handler modules
 * under `./handlers/` — zero business-logic rewrites and zero lost mechanisms.
 * Full per-action schemas remain available via `memory_verify(action="describe", ...)`.
 */
import type { Tool, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { ACTION_CATALOG } from "./action-catalog.ts";

export type LeanSafetyClass = "RO" | "W" | "DEST";

export interface LeanActionBinding {
  /** Underlying domain handler name (matches `./handlers/*.ts`). */
  internalName: string;
  /** Optional argument transform applied before invoking the domain handler. */
  transformArgs?: (args: Record<string, unknown>) =>
    | { ok: true; args: Record<string, unknown> }
    | { ok: false; error: string };
}

export interface LeanToolDefinition {
  name: string;
  safety: LeanSafetyClass;
  annotations: ToolAnnotations;
  description: string;
  actions: Record<string, LeanActionBinding>;
  /** Default action when caller omits `action` (optional; omitted means required). */
  defaultAction?: string;
}

const RO_ANNOTATIONS: ToolAnnotations = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const WRITE_ANNOTATIONS: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
});

const DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
});

function direct(internalName: string): LeanActionBinding {
  return { internalName };
}

function withFixedArgs(
  internalName: string,
  extra: Record<string, unknown>,
  stripKeys: string[] = [],
): LeanActionBinding {
  return {
    internalName,
    transformArgs: (args) => {
      const next = { ...args };
      for (const k of stripKeys) delete next[k];
      return { ok: true, args: { ...next, ...extra } };
    },
  };
}

export const LEAN_TOOL_DEFINITIONS: readonly LeanToolDefinition[] = [
  // ── 7 Pure Read-Only Tools (readOnlyHint: true) ────────────────────────────
  {
    name: "memory_context",
    safety: "RO",
    annotations: RO_ANNOTATIONS,
    description:
      "Read-only context, retrieval, recall, search, query, recovery, and lifecycle inspection. Use action='session' on turn 1, 'search'/'recall'/'read'/'ranked'/'tree'/'orchestrate' for lookup, 'query'/'more' for shortened originals, 'trace'/'loops'/'transcripts'/'compress'/'episodes'/'enclave'/'overlays' for specialized reads, and 'lifecycle_status'/'evaluate_promotion'/'generalize' for read-only lifecycle inspection.",
    actions: {
      session: direct("get_context"),
      search: direct("search"),
      recall: direct("memory_recall"),
      read: direct("memory_read"),
      ranked: direct("memory_ranked_retrieval"),
      tree: direct("memory_tree_search"),
      query: direct("memory_query"),
      more: direct("memory_more"),
      trace: direct("memory_trace"),
      loops: direct("memory_loops"),
      transcripts: direct("memory_search_transcripts"),
      compress: direct("memory_compress"),
      orchestrate: direct("muse_context"),
      episodes: direct("muse_episodes"),
      enclave: direct("muse_enclave_recall"),
      overlays: direct("muse_overlay_status"),
      lifecycle_status: direct("memory_lifecycle_status"),
      evaluate_promotion: direct("memory_evaluate_promotion"),
      generalize: direct("memory_generalize"),
    },
  },
  {
    name: "memory_code_read",
    safety: "RO",
    annotations: RO_ANNOTATIONS,
    description:
      "Read-only code intelligence, AST graph, anchor checks, drift scans, historical rationale, impact/PR context, bug clusters, tech debt, and preflight checks. Note: preflight_command guards shell commands (T-621); preflight_files checks file/symbol invariants.",
    actions: {
      graph_status: direct("graph_status"),
      intel_status: direct("memory_code_intel_status"),
      symbols: direct("memory_code_intel_symbols"),
      blast_radius: direct("memory_code_intel_blast_radius"),
      anchor_verify: direct("memory_anchor_verify"),
      anchor_audit: direct("memory_anchor_audit"),
      code_for_memory: direct("muse_code_for_memory"),
      memory_for_code: direct("muse_memory_for_code"),
      drift: direct("memory_drift"),
      drift_audit: direct("memory_drift_audit"),
      why: direct("muse_why"),
      impact: direct("muse_code_impact"),
      pr_context: direct("muse_pr_context"),
      bug_clusters: direct("muse_bug_clusters"),
      tech_debt: direct("muse_tech_debt"),
      preflight_command: direct("memory_preflight"),
      preflight_files: direct("muse_preflight"),
    },
  },
  {
    name: "memory_knowledge_read",
    safety: "RO",
    annotations: RO_ANNOTATIONS,
    description:
      "Read-only access to compiled wiki pages, extracted entities, PageIndex trees, Architecture Decision Records (ADRs), procedural playbooks, and remediation playbook synthesis.",
    actions: {
      wiki_get: direct("memory_wiki_get"),
      wiki_search: direct("memory_wiki_search"),
      entity_get: direct("memory_entities_get"),
      entity_search: direct("memory_entities_search"),
      pageindex_search: direct("memory_pageindex_search"),
      adr_list: direct("memory_adr_list"),
      playbook_recall: direct("muse_playbook_recall"),
      remediation_playbooks: direct("muse_remediation_playbooks"),
    },
  },
  {
    name: "memory_state_read",
    safety: "RO",
    annotations: RO_ANNOTATIONS,
    description:
      "Read-only access to active working constraints (CURRENT.md), compaction threshold checks, user persona profile (USER.md), permanent core partitions (CORE.md), and unified settings.",
    actions: {
      current: withFixedArgs("memory_current", { action: "get" }, ["constraint", "text"]),
      compaction_check: direct("memory_compaction_check"),
      user: direct("memory_get_user_profile"),
      core: withFixedArgs("memory_core", {}, ["set", "remove"]),
      settings: direct("memory_settings_get"),
    },
  },
  {
    name: "memory_provenance_read",
    safety: "RO",
    annotations: RO_ANNOTATIONS,
    description:
      "Read-only access to provenance Source Ledger, Claim Ledger, frozen run snapshots, prompt templates (list/get/run), and Gauntlet iteration loop status.",
    actions: {
      source_list: direct("memory_source_list"),
      claim_list: direct("memory_claim_list"),
      freeze_list: direct("memory_freeze_list"),
      prompt_list: direct("memory_prompt_list"),
      prompt_get: direct("memory_prompt_get"),
      prompt_run: direct("memory_prompt_run"),
      loop_status: direct("memory_loop_status"),
    },
  },
  {
    name: "memory_verify",
    safety: "RO",
    annotations: RO_ANNOTATIONS,
    description:
      "Read-only verification, diagnostics, audit trail, health gate, ROI metrics, regression sentry, flaky tests, Ed25519/packet attestation, schema introspection (describe), profile listing, and agent/provider detection.",
    actions: {
      audit: direct("memory_audit"),
      validate: direct("memory_validate"),
      strict: direct("memory_verify_strict"),
      roi: direct("memory_roi"),
      health: direct("muse_health"),
      sentry: direct("muse_regression_sentry"),
      flaky: direct("muse_flaky_tests"),
      attestation: direct("muse_attestation_verify"),
      describe: direct("memory_describe"),
      profiles: direct("muse_profile_list"),
      detect_providers: direct("memory_detect_providers"),
      detect_agents: direct("memory_detect_agents"),
    },
  },
  {
    name: "memory_sync_read",
    safety: "RO",
    annotations: RO_ANNOTATIONS,
    description:
      "Read-only peer synchronization inspection, signed SyncPacket rendering (broadcast), cross-project mesh topology/queries/audits, and portable snapshot export.",
    actions: {
      broadcast: direct("muse_sync_broadcast"),
      status: direct("muse_sync_status"),
      mesh_status: direct("muse_mesh_status"),
      mesh_query: direct("muse_mesh_query"),
      mesh_audit: direct("muse_mesh_audit"),
      export: direct("memory_export"),
    },
  },

  // ── 4 Non-Destructive Write Tools ──────────────────────────────────────────
  {
    name: "memory_capture",
    safety: "W",
    annotations: WRITE_ANNOTATIONS,
    description:
      "Accumulating writes with inline Vibeguard secret scanning: capture entries/negative lessons/observations, harvest conversations/turns/transcripts, record sessions, submit feedback/test_feedback, curate empirical evidence, enrich with code intel, and verify fix test commands.",
    defaultAction: "entry",
    actions: {
      entry: direct("memory_capture"),
      negative: direct("memory_negative_capture"),
      observe: direct("memory_observe"),
      harvest: direct("memory_harvest"),
      harvest_turn: direct("memory_harvest_turn"),
      transcript: direct("memory_import_transcript"),
      session: direct("record_session"),
      feedback: direct("memory_feedback"),
      test_feedback: direct("memory_test_feedback"),
      curate: direct("memory_curate"),
      enrich: direct("memory_enrich"),
      verify: direct("memory_verify"),
    },
  },
  {
    name: "memory_lifecycle_write",
    safety: "W",
    annotations: WRITE_ANNOTATIONS,
    description:
      "Non-destructive lifecycle transitions and knowledge compounding: confirm (supports require_status='disputed' and resolution), supersede/change, stale/end, correct, revert, reject, link, resolve_conflict, archive, rehydrate, promote, flush_pending, consolidate, rollup, distill, distill_observations, and distill_route.",
    actions: {
      confirm: direct("memory_confirm"),
      supersede: direct("memory_supersede"),
      change: withFixedArgs("memory_lifecycle", { verb: "change" }),
      stale: direct("memory_mark_stale"),
      end: withFixedArgs("memory_lifecycle", { verb: "end" }),
      correct: withFixedArgs("memory_lifecycle", { verb: "correct" }),
      revert: withFixedArgs("memory_lifecycle", { verb: "revert" }),
      reject: direct("memory_reject"),
      link: direct("memory_link"),
      resolve_conflict: direct("memory_resolve_conflict"),
      archive: direct("memory_archive"),
      rehydrate: direct("memory_rehydrate"),
      promote: direct("memory_promote"),
      flush_pending: direct("memory_flush_pending"),
      consolidate: direct("memory_consolidate"),
      rollup: direct("memory_rollup"),
      distill: direct("memory_distill"),
      distill_observations: direct("memory_distill_observations"),
      distill_route: direct("memory_distill_route"),
    },
  },
  {
    name: "memory_state_write",
    safety: "W",
    annotations: WRITE_ANNOTATIONS,
    description:
      "Non-destructive state & configuration updates: append active constraints (CURRENT.md), record checkpoints or compaction handoffs, update USER.md profile, edit/remove CORE.md partitions, and update unified settings (autoSave stays TTY-only).",
    actions: {
      current: withFixedArgs("memory_current", { action: "append" }),
      checkpoint: direct("memory_checkpoint"),
      handoff: direct("memory_compact_handoff"),
      user: direct("memory_set_user_profile"),
      core: {
        internalName: "memory_core",
        transformArgs: (args) => {
          if (args.set === undefined && args.remove !== true) {
            return {
              ok: false,
              error: "memory_state_write action='core' requires 'set' or 'remove: true' (use memory_state_read for reads)",
            };
          }
          return { ok: true, args: { ...args } };
        },
      },
      settings: direct("memory_settings_set"),
    },
  },
  {
    name: "memory_ops_write",
    safety: "W",
    annotations: WRITE_ANNOTATIONS,
    description:
      "Non-destructive builders, ledgers, sync ingest, mesh linking, migration, and agent wiring: graph_index, anchor_create, wiki_compile, pageindex_index/import, adr_record, playbook_record, source_add, claim_record, freeze_run, loop_record, sync_ingest/pool, mesh_link, migrate, and connect.",
    actions: {
      graph_index: direct("graph_index"),
      anchor_create: direct("memory_anchor_create"),
      wiki_compile: direct("memory_wiki_compile"),
      pageindex_index: direct("memory_pageindex_index"),
      pageindex_import: direct("memory_pageindex_import"),
      adr_record: direct("memory_adr_record"),
      playbook_record: direct("muse_playbook_record"),
      source_add: direct("memory_source_add"),
      claim_record: direct("memory_claim_record"),
      freeze_run: direct("memory_freeze_run"),
      loop_record: direct("memory_loop_record"),
      sync_ingest: direct("muse_sync_ingest"),
      sync_pool: direct("muse_sync_pool"),
      mesh_link: {
        internalName: "muse_mesh_link",
        transformArgs: (args) => {
          const next = { ...args };
          const op = next.operation !== undefined ? String(next.operation) : next.unlink === true ? "unlink" : "link";
          if (op !== "link" && op !== "unlink") {
            return { ok: false, error: `Invalid mesh_link operation '${op}' (expected 'link' or 'unlink')` };
          }
          delete next.operation;
          delete next.unlink;
          return { ok: true, args: { ...next, action: op } };
        },
      },
      migrate: direct("memory_migrate"),
      connect: direct("memory_connect"),
    },
  },

  // ── 1 Isolated Destructive Tool (destructiveHint: true) ────────────────────
  {
    name: "memory_destructive",
    safety: "DEST",
    annotations: DESTRUCTIVE_ANNOTATIONS,
    description:
      "Destructive or overwriting store mutations isolated behind one explicit gate: delete (tombstone), forget (lifecycle forget verb), restore (replay/mirror rebuild), import (overwrite-capable snapshot import), disconnect_pageindex (removes trees), and reconcile_anchors (prune drifted/orphaned anchors).",
    actions: {
      delete: direct("memory_delete"),
      forget: withFixedArgs("memory_lifecycle", { verb: "forget" }),
      restore: direct("memory_restore"),
      import: direct("memory_import"),
      disconnect_pageindex: direct("memory_disconnect_pageindex"),
      reconcile_anchors: direct("muse_reconcile_anchors"),
    },
  },
];

export const LEAN_TOOL_MAP: ReadonlyMap<string, LeanToolDefinition> = new Map(
  LEAN_TOOL_DEFINITIONS.map((def) => [def.name, def]),
);

export const LEAN_TOOL_NAMES: readonly string[] = LEAN_TOOL_DEFINITIONS.map((def) => def.name);

export const LEAN_READ_ONLY_TOOL_NAMES: readonly string[] = LEAN_TOOL_DEFINITIONS
  .filter((def) => def.safety === "RO")
  .map((def) => def.name);

export const LEAN_NON_DESTRUCTIVE_TOOL_NAMES: readonly string[] = LEAN_TOOL_DEFINITIONS
  .filter((def) => def.safety !== "DEST")
  .map((def) => def.name);

/** Build the advertised MCP `Tool` object for a lean tool definition. */
export function buildLeanCatalogTool(def: LeanToolDefinition): Tool {
  const actionNames = Object.keys(def.actions);
  const inputSchema: Tool["inputSchema"] = {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: actionNames,
        description: `Operation to execute on ${def.name}. Call memory_verify(action="describe", tool="${def.name}", sub_action="<action>") for the full parameter schema.`,
      },
      dir: {
        type: "string",
        description: "Optional project directory override (must stay within allowed roots).",
      },
    },
    ...(def.defaultAction ? {} : { required: ["action"] }),
    additionalProperties: true,
  };
  return {
    name: def.name,
    description: def.description,
    inputSchema,
  };
}

export type ResolvedLeanAction =
  | { ok: true; internalName: string; handlerArgs: Record<string, unknown>; definition: LeanToolDefinition; action: string }
  | { ok: false; error: string };

/** Resolve a lean MCP tool call `(name, args)` into its domain handler call. */
export function resolveLeanAction(
  name: string,
  args: Record<string, unknown>,
): ResolvedLeanAction {
  const def = LEAN_TOOL_MAP.get(name);
  if (!def) {
    return {
      ok: false,
      error: `unknown tool ${name} (available: ${LEAN_TOOL_NAMES.join(", ")})`,
    };
  }
  const rawAction = args.action !== undefined && args.action !== null ? String(args.action).trim() : "";
  const action = rawAction || def.defaultAction || "";
  if (!action) {
    return {
      ok: false,
      error: `tool '${name}' requires 'action' (valid: ${Object.keys(def.actions).join(", ")})`,
    };
  }
  const binding = def.actions[action];
  if (!binding) {
    return {
      ok: false,
      error: `unknown action '${action}' for tool '${name}' (valid: ${Object.keys(def.actions).join(", ")})`,
    };
  }

  // Strip router's `action` key unless the underlying handler expects its own
  // (e.g. `memory_current` / `memory_audit`, supplied by `transformArgs`).
  const baseArgs = { ...args };
  if (action !== "audit" && binding.internalName !== "memory_audit") {
    delete baseArgs.action;
  }

  if (binding.transformArgs) {
    const transformed = binding.transformArgs(baseArgs);
    if (!transformed.ok) return transformed;
    return {
      ok: true,
      internalName: binding.internalName,
      handlerArgs: transformed.args,
      definition: def,
      action,
    };
  }

  return {
    ok: true,
    internalName: binding.internalName,
    handlerArgs: baseArgs,
    definition: def,
    action,
  };
}

/**
 * Schema introspection for `memory_verify(action="describe", tool=..., sub_action=...)`.
 * Returns the lean tool envelope + valid actions, or the full parameter schema
 * from `ACTION_CATALOG` when `sub_action` is provided.
 */
export function describeLeanTool(toolName: string, subAction?: string): Record<string, unknown> | null {
  const def = LEAN_TOOL_MAP.get(toolName);
  if (!def) return null;

  if (subAction) {
    const binding = def.actions[subAction];
    if (!binding) return null;
    const actionSchema = ACTION_CATALOG.find((entry) => entry.name === binding.internalName);
    return {
      tool: def.name,
      action: subAction,
      safety: def.safety,
      annotations: def.annotations,
      internalHandler: binding.internalName,
      description: actionSchema?.description ?? def.description,
      inputSchema: actionSchema?.inputSchema ?? { type: "object", properties: {}, additionalProperties: true },
      ...(actionSchema?.outputSchema ? { outputSchema: actionSchema.outputSchema } : {}),
    };
  }

  return {
    ...buildLeanCatalogTool(def),
    safety: def.safety,
    annotations: def.annotations,
    actions: Object.keys(def.actions),
  };
}
