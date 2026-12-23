import type { GlobalSettings } from "./types.ts";
import { isLoopbackHost } from "../net.ts";
import { hasSecret } from "../secrets.ts";

const SAFE_PATH_REGEX = /^[a-zA-Z0-9_\/\.-]+$/;
const ENV_VAR_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validateSafePath(path: string, context = "Path"): void {
  if (!path || typeof path !== "string") {
    throw new Error(`${context}: invalid or missing path`);
  }
  if (path.includes("..") || path.startsWith("/") || path.includes("\\")) {
    throw new Error(`${context}: path traversal not allowed ("${path}")`);
  }
  if (!SAFE_PATH_REGEX.test(path)) {
    throw new Error(`${context}: path contains invalid characters ("${path}")`);
  }
}

/**
 * T-392: Validate embedderUrl against SSRF, cloud metadata injection, and dangerous protocols.
 * - Enforces http: or https:
 * - Restricts plain http: to loopback addresses (localhost, 127.0.0.1, ::1, 0.0.0.0) unless allowInsecureHttp is set.
 * - Blocks link-local metadata addresses (169.254.169.254, 169.254.0.0/16, metadata.google.internal).
 */
export function validateEmbedderUrl(
  urlStr: string,
  options: { allowInsecureHttp?: boolean } = {},
): { valid: boolean; error?: string } {
  if (!urlStr || typeof urlStr !== "string") {
    return { valid: false, error: "embedderUrl must be a non-empty string" };
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { valid: false, error: `Invalid URL format: "${urlStr}"` };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      valid: false,
      error: `Invalid protocol: "${parsed.protocol}". Only 'http:' and 'https:' are allowed`,
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  // Cloud metadata & link-local address defense
  if (
    hostname === "169.254.169.254" ||
    hostname.startsWith("169.254.") ||
    hostname === "metadata.google.internal" ||
    hostname.endsWith(".metadata.google.internal") ||
    hostname.startsWith("fe80:")
  ) {
    return {
      valid: false,
      error: `Access to cloud metadata or link-local address "${hostname}" is forbidden`,
    };
  }

  const isLoopback =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "0.0.0.0";

  if (parsed.protocol === "http:" && !isLoopback && !options.allowInsecureHttp) {
    return {
      valid: false,
      error: `Remote embedder endpoint "${urlStr}" must use HTTPS (plain HTTP is restricted to local loopback)`,
    };
  }

  return { valid: true };
}

/**
 * T-513: SSRF-validate intelligence.llm.url.
 * - Allows only https: or loopback http: (localhost, 127.0.0.1, ::1).
 * - Blocks embedded credentials, cloud metadata endpoints, and link-local / unspecified hosts.
 */
export function validateLlmUrl(urlStr: string): { valid: boolean; error?: string } {
  if (!urlStr || typeof urlStr !== "string") {
    return { valid: false, error: "intelligence.llm.url must be a non-empty string" };
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return { valid: false, error: `Invalid URL format: "${urlStr}"` };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      valid: false,
      error: `Invalid protocol: "${parsed.protocol}". Only 'http:' (loopback) and 'https:' are allowed`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      error: "Credentials must not be embedded in intelligence.llm.url; use intelligence.llm.apiKeyEnv",
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    hostname === "169.254.169.254" ||
    hostname.startsWith("169.254.") ||
    hostname === "metadata.google.internal" ||
    hostname.endsWith(".metadata.google.internal") ||
    hostname === "metadata.azure.internal" ||
    hostname === "100.100.100.200" ||
    hostname === "fd00:ec2::254" ||
    hostname.startsWith("fe80:") ||
    hostname === "0.0.0.0" ||
    hostname === "::"
  ) {
    return {
      valid: false,
      error: `Access to metadata, link-local, or unspecified address "${hostname}" is forbidden`,
    };
  }

  if (parsed.protocol === "http:" && !isLoopbackHost(hostname)) {
    return {
      valid: false,
      error: `Plaintext HTTP is restricted to loopback hosts (localhost, 127.0.0.1, ::1); got "${hostname}"`,
    };
  }

  return { valid: true };
}

export function validateSettings(settings: Partial<GlobalSettings>): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (settings.retrieval) {
    const r = settings.retrieval;
    if (r.defaultMode && !["tree", "vector", "hybrid"].includes(r.defaultMode)) {
      errors.push(`retrieval.defaultMode must be one of 'tree', 'vector', 'hybrid'`);
    }
    if (r.defaultTokenBudget !== undefined && (r.defaultTokenBudget <= 0 || !Number.isInteger(r.defaultTokenBudget))) {
      errors.push(`retrieval.defaultTokenBudget must be a positive integer`);
    }
    if (r.defaultDisclosureDepth && !["L1", "L2", "L3"].includes(r.defaultDisclosureDepth)) {
      errors.push(`retrieval.defaultDisclosureDepth must be one of 'L1', 'L2', 'L3'`);
    }
    if (r.hybridVectorWeight !== undefined && r.hybridTreeWeight !== undefined) {
      if (Math.abs(r.hybridVectorWeight + r.hybridTreeWeight - 1.0) > 0.001) {
        errors.push(`retrieval weights (hybridVectorWeight + hybridTreeWeight) must sum to 1.0`);
      }
    }
    // T-392: Validate embedderUrl
    if (r.embedderUrl) {
      const urlCheck = validateEmbedderUrl(r.embedderUrl);
      if (!urlCheck.valid && urlCheck.error) {
        errors.push(`retrieval.embedderUrl: ${urlCheck.error}`);
      }
    }
    if (r.nativeAcceleration !== undefined && typeof r.nativeAcceleration !== "boolean") {
      errors.push(`retrieval.nativeAcceleration must be a boolean`);
    }
    if (r.normalizedScoring !== undefined && typeof r.normalizedScoring !== "boolean") {
      errors.push(`retrieval.normalizedScoring must be a boolean`);
    }
  }

  if (settings.wiki) {
    const w = settings.wiki;
    if (w.outputDir) {
      try {
        validateSafePath(w.outputDir, "wiki.outputDir");
      } catch (err: any) {
        errors.push(err.message);
      }
    }
    if (w.minClusterSize !== undefined && w.minClusterSize <= 0) {
      errors.push(`wiki.minClusterSize must be positive`);
    }
  }

  if (settings.pageindex) {
    const p = settings.pageindex;
    if (p.storagePath) {
      try {
        validateSafePath(p.storagePath, "pageindex.storagePath");
      } catch (err: any) {
        errors.push(err.message);
      }
    }
  }

  if (settings.ui) {
    const u = settings.ui;
    if (u.defaultMode && !["tree", "graph", "timeline", "cluster"].includes(u.defaultMode)) {
      errors.push(`ui.defaultMode must be 'tree', 'graph', 'timeline', or 'cluster'`);
    }
    if (u.graphEngine && !["barnes-hut", "webgl", "auto"].includes(u.graphEngine)) {
      errors.push(`ui.graphEngine must be 'barnes-hut', 'webgl', or 'auto'`);
    }
  }

  // T-394: Validate mcp settings
  if (settings.mcp) {
    const m = settings.mcp;
    if (m.enabledTools !== undefined && !Array.isArray(m.enabledTools)) {
      errors.push(`mcp.enabledTools must be an array of tool name strings`);
    }
  }

  // T-394: Validate imports settings
  if (settings.imports) {
    const i = settings.imports;
    if (i.secretScanEnabled !== undefined && typeof i.secretScanEnabled !== "boolean") {
      errors.push(`imports.secretScanEnabled must be a boolean`);
    }
  }

  // T-513: Validate intelligence.llm settings
  if (settings.intelligence?.llm) {
    const llm = settings.intelligence.llm;
    if (llm.url !== undefined) {
      const urlCheck = validateLlmUrl(llm.url);
      if (!urlCheck.valid && urlCheck.error) {
        errors.push(urlCheck.error);
      }
    }
    if (llm.model !== undefined && (typeof llm.model !== "string" || llm.model.trim().length === 0)) {
      errors.push(`intelligence.llm.model must be a non-empty string`);
    }
    if (llm.apiKeyEnv !== undefined) {
      if (typeof llm.apiKeyEnv !== "string" || !ENV_VAR_NAME_REGEX.test(llm.apiKeyEnv) || hasSecret(llm.apiKeyEnv)) {
        errors.push(`intelligence.llm.apiKeyEnv must be a valid environment variable name (never a raw key)`);
      }
    }
    if (llm.timeoutMs !== undefined && (typeof llm.timeoutMs !== "number" || !Number.isInteger(llm.timeoutMs) || llm.timeoutMs <= 0)) {
      errors.push(`intelligence.llm.timeoutMs must be a positive integer`);
    }
    if (llm.maxTokens !== undefined && (typeof llm.maxTokens !== "number" || !Number.isInteger(llm.maxTokens) || llm.maxTokens <= 0)) {
      errors.push(`intelligence.llm.maxTokens must be a positive integer`);
    }
    if (llm.temperature !== undefined && (typeof llm.temperature !== "number" || !Number.isFinite(llm.temperature) || llm.temperature < 0 || llm.temperature > 2)) {
      errors.push(`intelligence.llm.temperature must be a finite number between 0 and 2`);
    }
  }

  // T-602: Validate context originals settings
  if (settings.context) {
    const c = settings.context;
    if (
      c.originalsRetentionDays !== undefined &&
      ![1, 7, 30].includes(c.originalsRetentionDays)
    ) {
      errors.push(`context.originalsRetentionDays must be 1, 7 or 30`);
    }
    if (
      c.originalsMaxMb !== undefined &&
      (typeof c.originalsMaxMb !== "number" || !Number.isFinite(c.originalsMaxMb) || c.originalsMaxMb <= 0)
    ) {
      errors.push(`context.originalsMaxMb must be a positive number`);
    }
  }

  // T-508: Validate autoSave and hooks settings
  const isValidAutoSave = (val: unknown): boolean => val === true || val === false || val === "pending";
  if (settings.autoSave !== undefined && !isValidAutoSave(settings.autoSave)) {
    errors.push(`autoSave must be true, false, or 'pending'`);
  }
  if (settings.hooks) {
    const h = settings.hooks;
    if (h.autoSave !== undefined && !isValidAutoSave(h.autoSave)) {
      errors.push(`hooks.autoSave must be true, false, or 'pending'`);
    }
    if (h.postToolUseNarration !== undefined && typeof h.postToolUseNarration !== "boolean") {
      errors.push(`hooks.postToolUseNarration must be a boolean`);
    }
    if (h.preflight !== undefined && !["off", "warn", "deny"].includes(h.preflight)) {
      errors.push(`hooks.preflight must be 'off', 'warn', or 'deny'`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * T-508: Detects whether a settings update payload attempts to set `autoSave`
 * (either top-level or under `hooks`) to `true`. Used to block non-TTY/MCP callers.
 */
export function containsAutoSaveTrue(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  if (Array.isArray(payload)) return payload.some((item) => containsAutoSaveTrue(item));
  const record = payload as Record<string, unknown>;
  if (record.autoSave === true) return true;
  for (const val of Object.values(record)) {
    if (val && typeof val === "object" && containsAutoSaveTrue(val)) {
      return true;
    }
  }
  return false;
}
