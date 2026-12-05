import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempRoot, cleanup } from "./helpers.ts";
import { openStore, propose, save, get } from "../src/store.ts";
import { getAuditTrail } from "../src/audit.ts";
import {
  parseExpiryPolicyYaml,
  serializeExpiryPolicyYaml,
  matchExpiryRule,
  evaluateExpiryPolicy,
  applyExpiryPolicy,
  EXPIRY_POLICY_PRESETS,
  getExpiryPolicyPreset,
  diffExpiryPolicies,
  resolveActiveExpiryPolicy,
  applyExpiryPolicyPreset,
  type ExpiryPolicyConfig,
} from "../src/retention/expiry_policy.ts";
import { main as cliMain } from "../src/cli.ts";
import { handlePolicyCommand } from "../src/cli/policy.ts";

describe("T-506: Expiry policy presets and confidence/provenance matchers", () => {
  let root: string;
  let memoryDir: string;

  beforeEach(() => {
    root = makeTempRoot();
    memoryDir = join(root, ".memory");
  });

  afterEach(() => {
    cleanup(root);
  });

  test("confidence_below and provenance matchers parse from YAML and match only intended entries", () => {
    const yamlContent = `
version: 1
rules:
  - name: pin_constraints
    type: constraint
    pinned: true
  - name: expire_low_conf_harvest
    confidence_below: 0.45
    provenance:
      channel: harvest
    ttl_days: 7
    reason: "Low-confidence harvested discovery"
  - name: expire_bot_agent
    provenance:
      channel: [mcp, sync]
      agent: auto-bot
    ttl_days: 14
  - name: shorthand_provenance
    provenance: web-scraper
    ttl_days: 3
`;
    const parsed = parseExpiryPolicyYaml(yamlContent);
    expect(parsed.rules.length).toBe(4);
    expect(parsed.rules[1]!.confidence_below).toBe(0.45);
    expect(parsed.rules[1]!.provenance).toEqual({ channel: "harvest" });
    expect(parsed.rules[2]!.provenance).toEqual({ channel: ["mcp", "sync"], agent: "auto-bot" });
    expect(parsed.rules[3]!.provenance).toBe("web-scraper");

    const baseEntry: any = {
      id: "m_1",
      title: "Sample",
      content: "Sample body",
      project: "core",
      type: "discovery",
      status: "candidate",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      source: "manual",
      tags: [],
    };

    // confidence_below boundary checks
    expect(
      matchExpiryRule(
        { ...baseEntry, confidence: 0.44, provenance: { channel: "harvest" } },
        parsed.rules[1]!,
      ),
    ).toBe(true);
    expect(
      matchExpiryRule(
        { ...baseEntry, confidence: 0, provenance: { channel: "harvest" } },
        parsed.rules[1]!,
      ),
    ).toBe(true);
    expect(
      matchExpiryRule(
        { ...baseEntry, confidence: 0.45, provenance: { channel: "harvest" } },
        parsed.rules[1]!,
      ),
    ).toBe(false);
    expect(
      matchExpiryRule(
        { ...baseEntry, confidence: 0.8, provenance: { channel: "harvest" } },
        parsed.rules[1]!,
      ),
    ).toBe(false);
    // Missing confidence does not match confidence_below
    expect(
      matchExpiryRule(
        { ...baseEntry, provenance: { channel: "harvest" } },
        parsed.rules[1]!,
      ),
    ).toBe(false);
    // Wrong provenance channel does not match
    expect(
      matchExpiryRule(
        { ...baseEntry, confidence: 0.2, provenance: { channel: "cli" } },
        parsed.rules[1]!,
      ),
    ).toBe(false);

    // Multi-field provenance matcher requires all specified fields
    expect(
      matchExpiryRule(
        { ...baseEntry, provenance: { channel: "MCP", agent: "Auto-Bot" } },
        parsed.rules[2]!,
      ),
    ).toBe(true);
    expect(
      matchExpiryRule(
        { ...baseEntry, provenance: { channel: "mcp", agent: "human" } },
        parsed.rules[2]!,
      ),
    ).toBe(false);

    // String shorthand checks channel / agent / source
    expect(
      matchExpiryRule(
        { ...baseEntry, source: "web-scraper" },
        parsed.rules[3]!,
      ),
    ).toBe(true);
    expect(
      matchExpiryRule(
        { ...baseEntry, source: "manual" },
        parsed.rules[3]!,
      ),
    ).toBe(false);
  });

  test("fixture policy preserves first-match-wins and never expires pinned or timeless constraints", () => {
    const store = openStore(memoryDir);
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const oldCreated = "2026-01-01T00:00:00.000Z";

    // Intended to expire: low-confidence harvested discovery
    const target = propose(store, {
      id: "m_target_harvest",
      title: "Low Conf Harvest",
      content: "Tentative guess from transcript.",
      project: "core",
      type: "discovery",
      provenance: { channel: "harvest", agent: "harvester" },
      created_at: oldCreated,
    });
    target.confidence = 0.2;
    save(store, target);

    // Should NOT expire: high-confidence harvested discovery
    const highConf = propose(store, {
      id: "m_high_conf",
      title: "High Conf Harvest",
      content: "Corroborated finding.",
      project: "core",
      type: "discovery",
      provenance: { channel: "harvest", agent: "harvester" },
      created_at: oldCreated,
    });
    highConf.confidence = 0.9;
    save(store, highConf);

    // Should NOT expire: CLI provenance (not harvest)
    const cliLowConf = propose(store, {
      id: "m_cli_low",
      title: "CLI Note",
      content: "Direct CLI capture.",
      project: "core",
      type: "discovery",
      provenance: { channel: "cli", agent: "user" },
      created_at: oldCreated,
    });
    cliLowConf.confidence = 0.1;
    save(store, cliLowConf);

    // Should NEVER expire: pinned entry even if low confidence & harvest
    const pinnedLow = propose(store, {
      id: "m_pinned_low",
      title: "Pinned Entry",
      content: "Must never expire or delete.",
      project: "core",
      type: "discovery",
      pinned: true,
      provenance: { channel: "harvest" },
      created_at: oldCreated,
    });
    pinnedLow.confidence = 0.05;
    save(store, pinnedLow);

    // Should NEVER expire: timeless constraint even under aggressive/low-confidence rules
    const timelessConstraint = propose(store, {
      id: "m_timeless_constraint",
      title: "Timeless Constraint",
      content: "Never disable authentication checks.",
      project: "core",
      type: "constraint",
      temporal_mode: "timeless",
      provenance: { channel: "harvest" },
      created_at: oldCreated,
    });
    timelessConstraint.confidence = 0.05;
    save(store, timelessConstraint);

    // Even a policy WITHOUT pin rules in front cannot expire pinned or timeless constraints
    const harshPolicy: ExpiryPolicyConfig = {
      version: 1,
      rules: [
        {
          name: "harsh_low_conf_harvest",
          confidence_below: 0.5,
          provenance: { channel: "harvest" },
          ttl_days: 5,
          reason: "Harsh match",
        },
      ],
    };

    const res = applyExpiryPolicy(store, harshPolicy, { now });
    expect(res.expired.map((e) => e.id)).toEqual([target.id]);
    expect(get(store, target.id)!.status).toBe("expired");
    expect(get(store, highConf.id)!.status).not.toBe("expired");
    expect(get(store, cliLowConf.id)!.status).not.toBe("expired");
    expect(get(store, pinnedLow.id)!.status).not.toBe("expired");
    expect(get(store, timelessConstraint.id)!.status).not.toBe("expired");

    // Direct evaluateExpiryPolicy check on timeless constraint
    const evalConstraint = evaluateExpiryPolicy(timelessConstraint, harshPolicy, now);
    expect(evalConstraint).not.toBeNull();
    expect(evalConstraint!.is_expired).toBe(false);
    expect(evalConstraint!.ttl_days).toBeNull();
  });

  test("presets (conservative, balanced, aggressive) are distinct, diffable, and YAML round-trip", () => {
    const c = getExpiryPolicyPreset("conservative");
    const b = getExpiryPolicyPreset("balanced");
    const a = getExpiryPolicyPreset("aggressive");

    expect(Object.keys(EXPIRY_POLICY_PRESETS)).toEqual(["conservative", "balanced", "aggressive"]);

    for (const preset of [c, b, a]) {
      const yamlText = serializeExpiryPolicyYaml(preset);
      const reparsed = parseExpiryPolicyYaml(yamlText);
      expect(reparsed.preset).toBe(preset.preset);
      expect(reparsed.rules.length).toBe(preset.rules.length);
      expect(serializeExpiryPolicyYaml(reparsed)).toBe(yamlText);
    }

    const diffCB = diffExpiryPolicies(c, b);
    expect(diffCB.hasChanges).toBe(true);
    expect(diffCB.unifiedDiff).toContain("--- current");
    expect(diffCB.unifiedDiff).toContain("+++ target");

    const diffBA = diffExpiryPolicies(b, a);
    expect(diffBA.hasChanges).toBe(true);

    const selfDiff = diffExpiryPolicies(b, getExpiryPolicyPreset("balanced"));
    expect(selfDiff.hasChanges).toBe(false);
  });

  test("applyExpiryPolicyPreset --dry-run makes zero writes; live apply writes expiry.yaml and updates policy show", async () => {
    const store = openStore(memoryDir);
    const now = Date.parse("2026-06-01T00:00:00.000Z");

    const oldHarvest = propose(store, {
      id: "m_harvest_old",
      title: "Old Harvest",
      content: "Harvested 15 days ago.",
      project: "core",
      type: "discovery",
      provenance: { channel: "harvest" },
      created_at: "2026-05-01T00:00:00.000Z",
    });
    oldHarvest.confidence = 0.3;
    save(store, oldHarvest);

    const constraint = propose(store, {
      id: "m_keep_constraint",
      title: "Hard Invariant",
      content: "Never drop audit logs.",
      project: "core",
      type: "constraint",
      temporal_mode: "timeless",
      created_at: "2025-01-01T00:00:00.000Z",
    });

    const policyPath = join(memoryDir, "expiry.yaml");
    expect(existsSync(policyPath)).toBe(false);
    const auditBefore = getAuditTrail(memoryDir).length;

    // 1. Dry run makes zero writes
    const dry = applyExpiryPolicyPreset(store, "aggressive", { dryRun: true, now });
    expect(dry.dryRun).toBe(true);
    expect(dry.wrotePolicy).toBe(false);
    expect(existsSync(policyPath)).toBe(false);
    expect(get(store, oldHarvest.id)!.status).toBe("candidate");
    expect(get(store, constraint.id)!.status).not.toBe("expired");
    expect(dry.application.expired.some((e) => e.id === oldHarvest.id)).toBe(true);
    expect(dry.application.expired.some((e) => e.id === constraint.id)).toBe(false);
    expect(getAuditTrail(memoryDir).length).toBe(auditBefore);

    // 2. CLI dry-run also makes zero writes
    const cliDryCode = await cliMain(["policy", "apply-preset", "balanced", "--dir", root, "--dry-run"]);
    expect(cliDryCode).toBe(0);
    expect(existsSync(policyPath)).toBe(false);
    expect(resolveActiveExpiryPolicy(memoryDir).source).toBe("builtin");

    // 3. CLI show works before applying preset
    const showBuiltin = await cliMain(["policy", "show", "--dir", root, "--json"]);
    expect(showBuiltin).toBe(0);

    // 4. Live apply via CLI writes expiry.yaml and activates preset
    const applyCode = await cliMain(["policy", "apply-preset", "conservative", "--dir", root]);
    expect(applyCode).toBe(0);
    expect(existsSync(policyPath)).toBe(true);
    const active = resolveActiveExpiryPolicy(memoryDir);
    expect(active.source).toBe("expiry.yaml");
    expect(active.preset).toBe("conservative");
    expect(readFileSync(policyPath, "utf8")).toContain("preset: conservative");

    // Switching to aggressive via API diffs against conservative
    const switched = applyExpiryPolicyPreset(store, "aggressive", { now });
    expect(switched.previousPreset).toBe("conservative");
    expect(switched.diff.hasChanges).toBe(true);
    expect(get(store, oldHarvest.id)!.status).toBe("expired");
    expect(get(store, constraint.id)!.status).not.toBe("expired");

    // 5. Usage errors return 2
    expect(await handlePolicyCommand({ positional: ["apply-preset", "unknown"], flags: { dir: root } })).toBe(2);
    expect(await handlePolicyCommand({ positional: ["bogus"], flags: { dir: root } })).toBe(2);
  });

  test("propose applies confidence_below policy at write time and persists confidence", () => {
    const store = openStore(memoryDir);
    writeFileSync(
      join(memoryDir, "expiry.yaml"),
      `version: 1
rules:
  - name: low_confidence_short_ttl
    confidence_below: 0.5
    ttl_days: 7
`,
      "utf8",
    );

    const low = propose(store, {
      title: "Low confidence write",
      content: "Tentative guess captured at write time.",
      project: "core",
      confidence: 0.2,
    });
    expect(low.confidence).toBe(0.2);
    expect(low.expires_at).toBeDefined();
    expect(Date.parse(low.expires_at!)).toBe(Date.parse(low.created_at) + 7 * 86_400_000);

    const high = propose(store, {
      title: "High confidence write",
      content: "Corroborated finding captured at write time.",
      project: "core",
      confidence: 0.9,
    });
    expect(high.confidence).toBe(0.9);
    expect(high.expires_at).toBeUndefined();
  });
});
