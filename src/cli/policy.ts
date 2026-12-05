import {
  EXPIRY_POLICY_PRESETS,
  applyExpiryPolicyPreset,
  isExpiryPolicyPresetName,
  resolveActiveExpiryPolicy,
  serializeExpiryPolicyYaml,
} from "../retention/expiry_policy.ts";
import { requireRoot, usageError, fail, type ParsedArgs } from "./shared.ts";

/**
 * T-506: `memory policy show` and `memory policy apply-preset <name> [--dry-run]`.
 */
export async function handlePolicyCommand({ positional = [], flags = {} }: ParsedArgs): Promise<number> {
  const sub = positional[0];
  const asJson = flags["json"] === "true";

  if (!sub || sub === "show") {
    const ctx = requireRoot(flags);
    if (!ctx) return 1;
    const active = resolveActiveExpiryPolicy(ctx.memoryDir);
    const availablePresets = Object.keys(EXPIRY_POLICY_PRESETS);

    if (asJson) {
      console.log(
        JSON.stringify(
          {
            ...active,
            available_presets: availablePresets,
          },
          null,
          2,
        ),
      );
      return 0;
    }

    const presetLabel = active.preset ? ` (preset=${active.preset})` : "";
    const pathLabel = active.path ? ` [${active.path}]` : "";
    console.log(`Active expiry policy: ${active.source}${presetLabel}${pathLabel}`);
    console.log(`Available presets: ${availablePresets.join(", ")}`);
    console.log("");
    console.log(serializeExpiryPolicyYaml(active.policy).trimEnd());
    return 0;
  }

  if (sub === "apply-preset") {
    const name = positional[1];
    if (!name || !isExpiryPolicyPresetName(name)) {
      return usageError(
        `policy apply-preset requires a valid preset name (conservative | balanced | aggressive)`,
      );
    }

    const ctx = requireRoot(flags);
    if (!ctx) return 1;
    const dryRun = flags["dry-run"] === "true";
    const applySweep = flags["no-sweep"] !== "true";

    try {
      const res = applyExpiryPolicyPreset(ctx.store, name, {
        dryRun,
        project: flags["project"],
        applySweep,
      });

      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }

      console.log(
        `${dryRun ? "[DRY RUN] " : ""}Expiry policy preset '${res.preset}'${res.wrotePolicy ? ` written to ${res.policyPath}` : " (no files written)"}`,
      );
      console.log(
        `Sweep summary: matched=${res.application.matched}, pinned=${res.application.pinned.length}, expired=${res.application.expired.length}, skipped=${res.application.skipped}`,
      );
      if (res.diff.hasChanges) {
        console.log("\nPolicy diff:");
        console.log(res.diff.unifiedDiff);
      } else {
        console.log("Policy diff: no changes.");
      }
      return 0;
    } catch (err: unknown) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  }

  return usageError(`unknown policy subcommand "${sub}". Supported: show, apply-preset`);
}
