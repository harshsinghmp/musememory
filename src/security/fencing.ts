import { redactSecrets } from "../secrets.ts";
import {
  DOCUMENT_MAX_BYTES,
  sanitizeContextForAgent,
  stripFenceTokens,
  wrapAgentContext,
} from "./context_sanitizer.ts";

export { DOCUMENT_MAX_BYTES, sanitizeContextForAgent, stripFenceTokens, wrapAgentContext };

const DEFAULT_FENCE_MAX_BYTES = 8192;

/**
 * Escapes and strips `<memory-context>`, `<muse-memory>`, and pseudo-system
 * instruction markup so untrusted memory payloads cannot break out of a fenced
 * `<memory-context>` injection block (T-508).
 */
export function sanitizeMemoryContextContent(
  input: string,
  maxBytes: number = DEFAULT_FENCE_MAX_BYTES,
): string {
  const sanitized = sanitizeContextForAgent(String(input ?? ""), maxBytes);
  return redactSecrets(
    sanitized
      .replace(/<\/memory-context>/gi, "[/memory-context]")
      .replace(/<memory-context(?:\s+[^>]*)?>/gi, "[memory-context]")
      .replace(/<\/muse-memory>/gi, "[/muse-memory]")
      .replace(/<muse-memory(?:\s+[^>]*)?>/gi, "[muse-memory]")
      .replace(/<\/?(?:system-instructions|context-pack)(?:\s+[^>]*)?>/gi, ""),
  );
}

/**
 * Wraps sanitized retrieval hits inside a fenced `<memory-context>` block
 * marked as untrusted data. Guarantees exactly one opening and one closing
 * `<memory-context>` tag in the returned string.
 */
export function wrapMemoryContext(
  input: string,
  maxBytes: number = DEFAULT_FENCE_MAX_BYTES,
): string {
  const body = sanitizeMemoryContextContent(input, maxBytes);
  return `<memory-context data-not-instructions="true">\n${body}\n</memory-context>`;
}
