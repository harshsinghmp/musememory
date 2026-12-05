import { redactSecrets } from "../secrets.ts";
import { DEFAULT_SETTINGS } from "../settings/defaults.ts";
import { getSettings } from "../settings/loader.ts";
import { validateLlmUrl } from "../settings/schema.ts";
import type { LlmSettings } from "../settings/types.ts";

export type LlmErrorCode =
  | "UNCONFIGURED"
  | "INVALID_URL"
  | "TIMEOUT"
  | "HTTP_ERROR"
  | "RESPONSE_TOO_LARGE"
  | "MALFORMED_RESPONSE"
  | "NETWORK_ERROR";

export const DEFAULT_LLM_TIMEOUT_MS = 30_000;
export const DEFAULT_LLM_MAX_TOKENS = 1024;
export const DEFAULT_LLM_TEMPERATURE = 0.2;
export const DEFAULT_LLM_API_KEY_ENV = "MUSE_LLM_API_KEY";
export const DEFAULT_MAX_LLM_RESPONSE_BYTES = 1024 * 1024; // 1 MiB

export type FetchImpl = typeof fetch;

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmCompletionRequest {
  messages: LlmMessage[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface LlmCompletionResult {
  content: string;
  model: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export interface LlmClientOptions {
  fetchImpl?: FetchImpl;
  maxResponseBytes?: number;
  env?: Record<string, string | undefined>;
}

export interface LlmClient {
  readonly url: string;
  readonly model: string;
  readonly apiKeyEnv: string;
  readonly timeoutMs: number;
  readonly maxTokens: number;
  readonly temperature: number;
  complete(request: LlmCompletionRequest): Promise<LlmCompletionResult>;
}

/**
 * Redacts both Vibeguard secret patterns and any literal API key value so
 * credentials can never leak into logs, stderr, or thrown error messages.
 */
export function redactLlmText(text: string, redactToken?: string): string {
  let out = redactSecrets(text);
  if (redactToken && redactToken.length > 0) {
    out = out.split(redactToken).join("[REDACTED]");
  }
  return out;
}

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;

  constructor(
    code: LlmErrorCode,
    message: string,
    options?: { status?: number; cause?: unknown; redactToken?: string },
  ) {
    super(redactLlmText(message, options?.redactToken));
    this.name = "LlmError";
    this.code = code;
    this.status = options?.status;
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export function resolveChatCompletionsUrl(rawUrl: string): string {
  const check = validateLlmUrl(rawUrl);
  if (!check.valid) {
    throw new LlmError("INVALID_URL", check.error ?? `Invalid LLM URL: "${rawUrl}"`);
  }
  const parsed = new URL(rawUrl.trim());
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = trimmedPath.endsWith("/chat/completions")
    ? trimmedPath
    : `${trimmedPath}/chat/completions`;
  return parsed.toString();
}

export function resolveLlmConfig(
  memoryDir?: string,
  overrides?: Partial<LlmSettings>,
): LlmSettings {
  const defaults = DEFAULT_SETTINGS.intelligence?.llm ?? {
    apiKeyEnv: DEFAULT_LLM_API_KEY_ENV,
    timeoutMs: DEFAULT_LLM_TIMEOUT_MS,
    maxTokens: DEFAULT_LLM_MAX_TOKENS,
    temperature: DEFAULT_LLM_TEMPERATURE,
  };
  const stored = memoryDir ? getSettings(memoryDir).intelligence?.llm : undefined;
  return {
    ...defaults,
    ...(stored ?? {}),
    ...(overrides ?? {}),
  };
}

export function isLlmConfigured(config: Partial<LlmSettings>): boolean {
  return Boolean(config.url?.trim() && config.model?.trim());
}

export function unconfiguredLlmMessage(): string {
  return [
    "LLM adapter is not configured.",
    "Set intelligence.llm.url and intelligence.llm.model (opt-in; HTTPS or loopback HTTP only):",
    "  memory settings set intelligence.llm.url http://127.0.0.1:11434/v1",
    "  memory settings set intelligence.llm.model llama3.2",
    "Optional API key env var (default MUSE_LLM_API_KEY): memory settings set intelligence.llm.apiKeyEnv MUSE_LLM_API_KEY",
  ].join("\n");
}

async function readBoundedResponseText(
  res: Response,
  maxBytes: number,
  redactToken?: string,
): Promise<string> {
  const contentLengthHeader = res.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {}
      throw new LlmError(
        "RESPONSE_TOO_LARGE",
        `LLM response exceeded ${maxBytes} byte cap (content-length=${declared})`,
        { redactToken },
      );
    }
  }

  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new LlmError(
              "RESPONSE_TOO_LARGE",
              `LLM response exceeded ${maxBytes} byte cap`,
              { redactToken },
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(merged);
  }

  const text = await res.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new LlmError(
      "RESPONSE_TOO_LARGE",
      `LLM response exceeded ${maxBytes} byte cap`,
      { redactToken },
    );
  }
  return text;
}

export function createLlmClient(
  config: Partial<LlmSettings>,
  options: LlmClientOptions = {},
): LlmClient {
  if (!config.url?.trim() || !config.model?.trim()) {
    throw new LlmError("UNCONFIGURED", unconfiguredLlmMessage());
  }

  const endpointUrl = resolveChatCompletionsUrl(config.url);
  const defaultModel = config.model.trim();
  const apiKeyEnv = config.apiKeyEnv?.trim() || DEFAULT_LLM_API_KEY_ENV;
  const defaultTimeoutMs =
    typeof config.timeoutMs === "number" && Number.isInteger(config.timeoutMs) && config.timeoutMs > 0
      ? config.timeoutMs
      : DEFAULT_LLM_TIMEOUT_MS;
  const defaultMaxTokens =
    typeof config.maxTokens === "number" && Number.isInteger(config.maxTokens) && config.maxTokens > 0
      ? config.maxTokens
      : DEFAULT_LLM_MAX_TOKENS;
  const defaultTemperature =
    typeof config.temperature === "number" && Number.isFinite(config.temperature)
      ? config.temperature
      : DEFAULT_LLM_TEMPERATURE;

  const doFetch: FetchImpl = options.fetchImpl ?? fetch;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_LLM_RESPONSE_BYTES;
  const envSource = options.env ?? process.env;

  return {
    url: endpointUrl,
    model: defaultModel,
    apiKeyEnv,
    timeoutMs: defaultTimeoutMs,
    maxTokens: defaultMaxTokens,
    temperature: defaultTemperature,

    async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
      const envVal = envSource[apiKeyEnv];
      const resolvedToken = typeof envVal === "string" && envVal.trim() ? envVal.trim() : undefined;
      const model = request.model?.trim() || defaultModel;
      const maxTokens = request.maxTokens ?? defaultMaxTokens;
      const temperature = request.temperature ?? defaultTemperature;
      const timeoutMs = request.timeoutMs ?? defaultTimeoutMs;

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (resolvedToken) {
        headers.authorization = `Bearer ${resolvedToken}`;
      }

      let res: Response;
      try {
        res = await doFetch(endpointUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model,
            messages: request.messages,
            max_tokens: maxTokens,
            temperature,
            stream: false,
          }),
          signal: controller.signal,
          // SSRF defense: never follow a 3xx to a different host/scheme.
          redirect: "manual",
        });
      } catch (err: unknown) {
        clearTimeout(timer);
        if (timedOut || (err instanceof Error && err.name === "AbortError")) {
          throw new LlmError("TIMEOUT", `LLM request timed out after ${timeoutMs}ms`, {
            redactToken: resolvedToken,
            cause: err,
          });
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new LlmError("NETWORK_ERROR", `LLM request failed: ${msg}`, {
          redactToken: resolvedToken,
          cause: err,
        });
      }

      try {
        if (res.status >= 300 && res.status < 400) {
          try {
            await res.body?.cancel();
          } catch {}
          const location = res.headers.get("location");
          throw new LlmError(
            "HTTP_ERROR",
            `LLM endpoint returned a redirect (HTTP ${res.status})${location ? ` to ${location.slice(0, 200)}` : ""}; redirects are disabled for SSRF safety`,
            { status: res.status, redactToken: resolvedToken },
          );
        }

        if (!res.ok) {
          let errDetail = "";
          try {
            const rawErr = await readBoundedResponseText(res, Math.min(maxResponseBytes, 16_384), resolvedToken);
            errDetail = rawErr.trim().slice(0, 300);
          } catch {
            // ignore error-body read failures
          }
          const suffix = errDetail ? `: ${errDetail}` : "";
          throw new LlmError(
            "HTTP_ERROR",
            `LLM endpoint returned HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}${suffix}`,
            { status: res.status, redactToken: resolvedToken },
          );
        }

        const rawText = await readBoundedResponseText(res, maxResponseBytes, resolvedToken);
        let parsed: any;
        try {
          parsed = JSON.parse(rawText);
        } catch (err: unknown) {
          throw new LlmError("MALFORMED_RESPONSE", "LLM endpoint returned invalid JSON", {
            redactToken: resolvedToken,
            cause: err,
          });
        }

        const choice = parsed && typeof parsed === "object" && Array.isArray(parsed.choices)
          ? parsed.choices[0]
          : undefined;
        const msg = choice?.message;
        if (!msg || typeof msg !== "object") {
          throw new LlmError(
            "MALFORMED_RESPONSE",
            "LLM response missing choices[0].message",
            { redactToken: resolvedToken },
          );
        }

        if (
          (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) ||
          msg.function_call !== undefined
        ) {
          throw new LlmError(
            "MALFORMED_RESPONSE",
            "LLM response contained disallowed tool calls",
            { redactToken: resolvedToken },
          );
        }

        if (typeof msg.content !== "string") {
          throw new LlmError(
            "MALFORMED_RESPONSE",
            "LLM response choices[0].message.content must be a string",
            { redactToken: resolvedToken },
          );
        }

        const usage = parsed.usage && typeof parsed.usage === "object"
          ? {
              promptTokens: typeof parsed.usage.prompt_tokens === "number" ? parsed.usage.prompt_tokens : undefined,
              completionTokens: typeof parsed.usage.completion_tokens === "number" ? parsed.usage.completion_tokens : undefined,
              totalTokens: typeof parsed.usage.total_tokens === "number" ? parsed.usage.total_tokens : undefined,
            }
          : undefined;

        return {
          content: redactLlmText(msg.content, resolvedToken),
          model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model : model,
          usage,
        };
      } catch (err: unknown) {
        if (err instanceof LlmError) throw err;
        if (timedOut || (err instanceof Error && err.name === "AbortError")) {
          throw new LlmError("TIMEOUT", `LLM request timed out after ${timeoutMs}ms`, {
            redactToken: resolvedToken,
            cause: err,
          });
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new LlmError("NETWORK_ERROR", `LLM response read failed: ${msg}`, {
          redactToken: resolvedToken,
          cause: err,
        });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function getConfiguredLlmClient(
  memoryDir?: string,
  overrides?: Partial<LlmSettings>,
  options?: LlmClientOptions,
): LlmClient | null {
  const cfg = resolveLlmConfig(memoryDir, overrides);
  if (!isLlmConfigured(cfg)) return null;
  return createLlmClient(cfg, options);
}
