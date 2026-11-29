import { chmodSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { getGlobalMemoryDir } from "./root.ts";
import { scanSecrets } from "./secrets.ts";
import { withStoreLock } from "./lock.ts";

export type UserArchetype = "developer" | "designer" | "marketer" | "casual" | "custom";

export const LOCAL_USER_INHERIT_MARKER = "<!-- INHERIT: GLOBAL -->";

const LOCAL_USER_TEMPLATE = `# Local Project User Profile (USER.md)
> Inherits from global \`~/.memory/USER.md\`. Add local project-specific overrides, role preferences, or rules below.

${LOCAL_USER_INHERIT_MARKER}
`;

export const ARCHETYPE_TEMPLATES: Record<UserArchetype, string> = {
  developer: `# User Profile & Preferences (USER.md)

- **Role**: Software Engineer / Developer
- **Communication Style**: Direct, concise, code-first, minimal filler text.
- **Preferences**:
  - Provide complete, runnable code diffs or snippets.
  - Explain non-obvious architecture decisions and potential edge cases.
  - Prefer modern toolchains, strict types, and automated verification before completion.
  - Fail fast and avoid swallowing errors.
`,

  designer: `# User Profile & Preferences (USER.md)

- **Role**: UI/UX Designer & Creative Technologist
- **Communication Style**: Visual, structured, empathetic, design-system oriented.
- **Preferences**:
  - Focus on visual hierarchy, accessibility (WCAG), micro-interactions, and aesthetics.
  - Prefer semantic components, Tailwind CSS / modern layout patterns, and responsive behavior.
  - Keep typography, color tokens, and spacing consistent.
  - Deliver polished, production-ready interfaces without placeholders.
`,

  marketer: `# User Profile & Preferences (USER.md)

- **Role**: Growth & Marketing Strategist
- **Communication Style**: Action-oriented, persuasive, high-conversion, audience-centric.
- **Preferences**:
  - Emphasize clear value propositions, engaging headlines, and strong calls-to-action (CTAs).
  - Structure content with punchy hooks, bullet points, and data-backed positioning.
  - Optimize for SEO keywords, readability, and conversion rate optimization (CRO).
  - Maintain a compelling, brand-aligned voice.
`,

  casual: `# User Profile & Preferences (USER.md)

- **Role**: General User / Problem Solver
- **Communication Style**: Friendly, plain English, jargon-free, straightforward.
- **Preferences**:
  - Give the direct answer first, followed by clear step-by-step guidance.
  - Avoid unnecessary technical complexity unless explicitly asked.
  - Provide helpful context and intuitive examples.
`,

  custom: `# User Profile & Preferences (USER.md)

- **Name**: [Your Name / Alias]
- **Role**: [Your Role / Title]
- **Communication Style**: [Preferred Tone: e.g. Concise / Detailed / Step-by-Step]
- **Key Preferences**:
  - [Preference 1: Toolchain / Language / Framework preferences]
  - [Preference 2: Formatting / Structure / Deliverable format]
`,
};

export interface UserProfileOptions {
  query?: string;
  archetype?: UserArchetype;
  files?: string[];
}

/**
 * Detect the active scope archetype from query intent, keywords, and file hints.
 */
export function detectScopeArchetype(query: string = "", hints: { files?: string[]; task?: string } = {}): UserArchetype {
  const text = `${query} ${hints.task ?? ""} ${(hints.files ?? []).join(" ")}`.toLowerCase();

  // 1. Designer signals
  const designRegex = /\b(ui|ux|css|style|styles|styling|tailwind|scss|sass|figma|animation|animations|gsap|component|components|layout|visual|visuals|design|designer|typography|colors|color|palette|theme|themes|responsive|mobile-first|wcag|a11y|accessibility|wireframe|mockup|interface|canvas|svg|font|fonts|frontend)\b/i;
  const designFileExts = /\.(css|scss|sass|svg|figma|styled\.[jt]sx?)$/i;

  // 2. Marketer signals
  const marketingRegex = /\b(marketing|copy|copywriting|seo|cro|conversion|conversions|landing page|cta|call to action|headline|hook|hooks|pitch|sales|funnel|funnels|growth|campaign|audience|retention|email campaign|ad copy|tagline|positioning|advertisement)\b/i;

  // 3. Casual signals
  const casualRegex = /\b(eli5|explain like i'm 5|explain simply|for beginners|in plain english|simple explanation|non-technical|overview for layman)\b/i;

  if (designRegex.test(text) || (hints.files && hints.files.some((f) => designFileExts.test(f)))) {
    return "designer";
  }

  if (marketingRegex.test(text)) {
    return "marketer";
  }

  if (casualRegex.test(text)) {
    return "casual";
  }

  return "developer";
}

export function userFilePath(memoryDir: string): string {
  return join(memoryDir, "USER.md");
}

function getDefaultProfile(archetype: UserArchetype = "developer"): string {
  return ARCHETYPE_TEMPLATES[archetype] ?? ARCHETYPE_TEMPLATES.developer;
}

/**
 * Retrieve the active USER.md profile content with dynamic scope auto-selection and local-to-global inheritance.
 */
export function getUserProfile(memoryDir?: string, options: UserProfileOptions = {}): string | null {
  const globalDir = getGlobalMemoryDir();
  const globalPath = userFilePath(globalDir);
  let globalContent = "";

  if (existsSync(globalPath)) {
    try {
      globalContent = readFileSync(globalPath, "utf8").trim();
    } catch {}
  }

  let localContent = "";
  let inheritsFromGlobal = false;

  if (memoryDir) {
    const localPath = userFilePath(memoryDir);
    if (existsSync(localPath)) {
      try {
        localContent = readFileSync(localPath, "utf8").trim();
        if (localContent.includes(LOCAL_USER_INHERIT_MARKER) || localContent.includes("@import")) {
          inheritsFromGlobal = true;
        }
      } catch {}
    }
  }

  // Determine active archetype
  const detectedArchetype = options.archetype ?? (options.query ? detectScopeArchetype(options.query, { files: options.files }) : undefined);

  // If local file exists and is completely standalone (does not inherit)
  if (localContent && !inheritsFromGlobal) {
    // If scope was detected and user wants dynamic scoping overlay
    if (detectedArchetype && detectedArchetype !== "developer") {
      const scopeTemplate = getDefaultProfile(detectedArchetype);
      return `${localContent}\n\n### Active Task Scope Directives (${detectedArchetype.toUpperCase()})\n${scopeTemplate.replace(/^# .*\n+/m, "")}`.trim();
    }
    return localContent;
  }

  // If we inherit or need base profile
  let baseProfile = globalContent;
  if (!baseProfile) {
    baseProfile = getDefaultProfile(detectedArchetype ?? "developer");
  } else if (detectedArchetype) {
    // Check if global content is a standard archetype or custom profile
    const isStandardArchetype = Object.values(ARCHETYPE_TEMPLATES).some((t) => t.trim() === globalContent);
    if (isStandardArchetype) {
      baseProfile = getDefaultProfile(detectedArchetype);
    } else if (detectedArchetype !== "developer") {
      // Overlay detected non-dev scope on custom profile
      const scopeTemplate = getDefaultProfile(detectedArchetype);
      baseProfile = `${baseProfile}\n\n### Active Task Scope Directives (${detectedArchetype.toUpperCase()})\n${scopeTemplate.replace(/^# .*\n+/m, "")}`.trim();
    }
  }

  // If local content has overrides after the inherit marker
  if (localContent && inheritsFromGlobal) {
    const localOverrides = localContent
      .replace(/^# [^\n]*\n+/m, "")
      .replace(/^> [^\n]*\n+/m, "")
      .replace(LOCAL_USER_INHERIT_MARKER, "")
      .trim();

    if (localOverrides.length > 0) {
      return `${baseProfile}\n\n### Local Project Preferences\n${localOverrides}`.trim();
    }
  }

  return baseProfile.trim() || null;
}

/**
 * #501: thrown when a hash-guarded `setUserProfile` finds that USER.md is not
 * the document the caller read. The file is left untouched.
 */
export class UserProfileConflictError extends Error {
  constructor(
    message: string,
    public readonly expectedHash: string,
    public readonly actualHash: string,
  ) {
    super(message);
    this.name = "UserProfileConflictError";
  }
}

export interface SetUserProfileOptions {
  /**
   * sha256 of the raw USER.md bytes the caller read (`getUserProfileHash`).
   * When the file exists and its hash differs, the write is refused with
   * `UserProfileConflictError` — a whole-document contract is never merged.
   * Omit it for an explicit blind set (the historical behaviour).
   */
  expectedHash?: string;
  /** Overwrite regardless of `expectedHash`. An explicit "I mean it". */
  force?: boolean;
  /** Store-lock timeout in ms. Rarely set; the default is the shared 5s. */
  lockTimeoutMs?: number;
}

/**
 * #501: sha256 of the raw USER.md bytes, or null when the file does not exist.
 *
 * This is change detection, not identity: it deliberately hashes the file as
 * written (and does not go through `computeContentDigest`, which normalises
 * whitespace and case). Two profiles that differ only in whitespace still hash
 * differently, which is what a change-detection token must do.
 */
export function getUserProfileHash(memoryDir: string): string | null {
  const targetPath = userFilePath(memoryDir);
  if (!existsSync(targetPath)) return null;
  return createHash("sha256").update(readFileSync(targetPath)).digest("hex");
}

/**
 * Save or update USER.md profile with inline Vibeguard secret inspection.
 *
 * USER.md is a whole-document contract (the user's style, preferences and
 * project choices), not a sectioned flow document like CURRENT.md. Two people
 * editing it concurrently cannot be merged into something either of them
 * wrote, so the write runs under the store lock and — when the caller passes
 * `expectedHash` — refuses a concurrent replacement instead of overwriting it.
 *
 * Missing `expectedHash` keeps the historical behaviour: an explicit blind set,
 * which is what the MCP tool and the UI call sites do.
 */
export function setUserProfile(memoryDir: string, content: string, options: SetUserProfileOptions = {}): void {
  const secrets = scanSecrets(content);
  if (secrets.length > 0) {
    throw new Error(`Secret detected in USER.md: ${secrets.join(", ")}`);
  }

  if (!existsSync(memoryDir)) {
    mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  }

  const targetPath = userFilePath(memoryDir);

  withStoreLock(memoryDir, () => {
    if (!options.force && options.expectedHash !== undefined) {
      const actualHash = getUserProfileHash(memoryDir);
      if (actualHash !== null && actualHash !== options.expectedHash) {
        throw new UserProfileConflictError(
          `USER.md changed on disk since it was read (expected sha256 ${options.expectedHash}, found ${actualHash}). ` +
            `USER.md is a whole-document contract and is never merged: re-read the profile with 'memory user get', ` +
            `reapply your changes, then retry — or pass --force to overwrite deliberately.`,
          options.expectedHash,
          actualHash,
        );
      }
    }

    // #512: USER.md describes the person, not the project. Create it 0o600 and
    // tighten an existing file — `mode` only applies when the file is created.
    writeFileSync(targetPath, content.trim() + "\n", { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(targetPath, 0o600);
    } catch {
      // Best effort: a read-only mount keeps the mode it has.
    }
  }, options.lockTimeoutMs !== undefined ? { timeoutMs: options.lockTimeoutMs } : {});
}

/**
 * Initialize USER.md. If isLocal is true, creates a reference pointing to the global profile.
 */
export function initUserProfile(
  memoryDir: string,
  archetype: UserArchetype = "developer",
  overwrite = false,
  isLocal = false
): string {
  const targetPath = userFilePath(memoryDir);
  if (existsSync(targetPath) && !overwrite) {
    const existing = readFileSync(targetPath, "utf8");
    if (!isLocal && existing.trim() === LOCAL_USER_TEMPLATE.trim()) {
      // Proceed to set selected archetype
    } else {
      return existing;
    }
  }

  if (!existsSync(memoryDir)) {
    mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  }

  const content = isLocal ? LOCAL_USER_TEMPLATE : getDefaultProfile(archetype);
  setUserProfile(memoryDir, content);
  return content;
}
