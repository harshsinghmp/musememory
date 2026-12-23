import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./store.ts";
import { list, slugifyId } from "./store.ts";
import { scanSecrets } from "./secrets.ts";
import { tokenize } from "./retrieval.ts";
import { clusterByTokenOverlap, tokenBag, mergeBag, dominantTopicTokens } from "./consolidate.ts";
import type { MemoryEntry } from "./types.ts";

export interface DistillOptions {
  /** Minimum cluster size to emit a skill (default 3). */
  minCount?: number;
  dryRun?: boolean;
  /** Override output dir (defaults to <workspaceRoot>/.agents/skills). */
  skillsDir?: string;
}

export interface DistillReport {
  created: { slug: string; path: string; members: string[] }[];
  skippedExisting: { slug: string; members: string[] }[];
  clustersBelowThreshold: number;
}

function fixTokens(e: MemoryEntry): Map<string, number> {
  // Title weighted 2x, tags weighted 2x so shared tags strongly bind a cluster.
  const bag = tokenBag(e.title, 2);
  mergeBag(bag, tokenBag((e.tags ?? []).join(" "), 2));
  return bag;
}

export interface SkillClusterCandidate {
  slug: string;
  path: string;
  topic: string[];
  cluster: MemoryEntry[];
  members: string[];
  exists: boolean;
}

export function collectSkillClusterCandidates(
  store: Store,
  workspaceRoot: string,
  options: DistillOptions = {},
): { candidates: SkillClusterCandidate[]; clustersBelowThreshold: number } {
  const minCount = options.minCount ?? 3;
  let clustersBelowThreshold = 0;
  const candidates: SkillClusterCandidate[] = [];

  const fixes = list(store)
    .filter((e) => e.status === "confirmed" && e.type === "fix")
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)); // oldest first

  const clusters = clusterByTokenOverlap(fixes, fixTokens, 0.5);
  const skillsDir = options.skillsDir ?? join(workspaceRoot, ".agents", "skills");

  for (const cluster of clusters) {
    if (cluster.length < minCount) {
      clustersBelowThreshold++;
      continue;
    }

    const topic = dominantTopicTokens(cluster.map((e) => e.title));
    const slug = slugifyId(topic.join("-") || "skill");
    const dir = join(skillsDir, slug);
    const memberIds = cluster.map((e) => e.id);
    candidates.push({
      slug,
      path: join(dir, "SKILL.md"),
      topic,
      cluster,
      members: memberIds,
      exists: existsSync(dir),
    });
  }

  return { candidates, clustersBelowThreshold };
}

/**
 * Self-Evolving Skill Distillation:
 * cluster confirmed fix-type entries by tag overlap + title token similarity;
 * clusters with >= minCount members become `.agents/skills/<slug>/SKILL.md`
 * with frontmatter and deduplicated steps ordered oldest-first. Existing skill
 * folders are never overwritten. Generated content is secret-scanned.
 */
export function distillSkills(store: Store, workspaceRoot: string, options: DistillOptions = {}): DistillReport {
  const report: DistillReport = { created: [], skippedExisting: [], clustersBelowThreshold: 0 };
  const { candidates, clustersBelowThreshold } = collectSkillClusterCandidates(store, workspaceRoot, options);
  report.clustersBelowThreshold = clustersBelowThreshold;

  for (const candidate of candidates) {
    if (candidate.exists) {
      report.skippedExisting.push({ slug: candidate.slug, members: candidate.members });
      continue;
    }

    const md = renderSkillMd(candidate.cluster, candidate.topic);
    const secrets = scanSecrets(md);
    if (secrets.length > 0) {
      throw new Error(`Secret detected in generated SKILL.md for '${candidate.slug}': ${secrets.join(", ")}`);
    }

    if (!options.dryRun) {
      mkdirSync(join(candidate.path, ".."), { recursive: true });
      writeFileSync(candidate.path, md, "utf8");
    }
    report.created.push({ slug: candidate.slug, path: candidate.path, members: candidate.members });
  }

  return report;
}

/** Frontmatter + distilled steps: lines deduped case-insensitively, ordered by entry age. */
function renderSkillMd(cluster: MemoryEntry[], topic: string[]): string {
  const name = (topic.join(" ") || "recurring fix")
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const description = `Distilled recurring fix pattern from ${cluster.length} confirmed memories`;
  const seen = new Set<string>();
  const steps: string[] = [];
  for (const e of cluster) {
    for (const raw of e.content.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push(`- ${line}`);
    }
  }
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# Skill: ${name}\n\n${steps.join("\n")}\n`;
}
