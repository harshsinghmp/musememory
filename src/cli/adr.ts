import { listAdrs, recordAdr } from "../adrs/index.ts";
import type { MemoryEntry, AdrStatus } from "../types.ts";
import { requireRoot, fail, type ParsedArgs } from "./shared.ts";

/**
 * Issue #443: `docs/living-architecture-and-drift.md` and the shipped
 * `muse-drift` skill both document `memory adr`, but no `case "adr"` existed in
 * `src/cli.ts`, so every documented example exited 2 with `unknown command`.
 * The engine (`recordAdr` / `listAdrs`) already worked — only the MCP tools
 * exposed it. This handler is the missing CLI surface.
 *
 * `create` and `record` are the same subcommand: the two docs disagree on the
 * verb, so both spellings are accepted rather than declaring one of them wrong.
 */

/** The ADR statuses the engine understands, in lifecycle order. */
export const ADR_STATUSES: readonly AdrStatus[] = ["proposed", "accepted", "superseded", "rejected"];

const USAGE = `Usage:
  memory adr list [--status <status>] [--json]
  memory adr create --title <t> --context <c> --decision <d> --consequences <c>
                    [--status <status>] [--supersedes <id|number>] [--number <n>]
                    [--project <p>] [--files <a,b>] [--symbols <x,y>] [--json]
  memory adr record ...            # alias of "create" — both verbs are supported

Statuses: ${ADR_STATUSES.join(" | ")}
Consequences: one per line; prefix a line with "+" for a positive consequence and
              "-" for a negative/trade-off, otherwise it is recorded as neutral.`;

function printUsage(): void {
  console.error(USAGE);
}

function isTrue(value: unknown): boolean {
  return value === true || value === "true" || value === "";
}

/** Splits a comma- or newline-separated flag value into trimmed non-empty parts. */
function splitList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const parts = raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

/**
 * Normalises an ADR status flag. Case-insensitive so `--status Accepted` works,
 * but an unknown value is a hard error naming what IS accepted.
 */
function parseStatus(raw: string): AdrStatus | null {
  const normalized = raw.trim().toLowerCase();
  return ADR_STATUSES.find((s) => s === normalized) ?? null;
}

function invalidStatus(raw: string): number {
  return fail(`invalid --status "${raw}" — valid statuses: ${ADR_STATUSES.join(", ")}`);
}

/** Splits `--consequences` into the three buckets the engine formats. */
function parseConsequences(raw: string): {
  positive: string[];
  negative: string[];
  neutral: string[];
} {
  const positive: string[] = [];
  const negative: string[] = [];
  const neutral: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("+")) positive.push(trimmed.slice(1).trim());
    else if (trimmed.startsWith("-")) negative.push(trimmed.slice(1).trim());
    else neutral.push(trimmed);
  }
  return { positive, negative, neutral };
}

function toRow(entry: MemoryEntry): { id: string; number: string; status: string; title: string } {
  return {
    id: entry.id,
    number: entry.adr?.adr_number !== undefined ? `ADR-${entry.adr.adr_number}` : "ADR-?",
    status: entry.adr?.status ?? entry.status,
    title: entry.title,
  };
}

function adrList(parsed: ParsedArgs): number {
  const statusRaw = parsed.flags["status"];
  let status: AdrStatus | undefined;
  if (statusRaw !== undefined) {
    const parsedStatus = parseStatus(statusRaw);
    // Validated before resolving the workspace so a typo never creates `.memory`.
    if (!parsedStatus) return invalidStatus(statusRaw);
    status = parsedStatus;
  }

  const ctx = requireRoot(parsed.flags);
  if (!ctx) return fail("could not resolve project root or initialize .memory directory");

  const adrs = listAdrs(ctx.store, status);

  if (isTrue(parsed.flags["json"])) {
    console.log(
      JSON.stringify({ total: adrs.length, adrs: adrs.map(toRow) }, null, 2),
    );
    return 0;
  }

  if (adrs.length === 0) {
    console.log(
      status
        ? `No ADRs with status "${status}".`
        : `No ADRs recorded yet — record one with: memory adr create --title <t> --context <c> --decision <d> --consequences <c>`,
    );
    return 0;
  }

  const rows = adrs.map(toRow);
  const idWidth = Math.max("ID".length, ...rows.map((r) => r.id.length));
  const numberWidth = Math.max("ADR".length, ...rows.map((r) => r.number.length));
  const statusWidth = Math.max("STATUS".length, ...rows.map((r) => r.status.length));

  console.log(`${"ID".padEnd(idWidth)}  ${"ADR".padEnd(numberWidth)}  ${"STATUS".padEnd(statusWidth)}  TITLE`);
  for (const row of rows) {
    console.log(
      `${row.id.padEnd(idWidth)}  ${row.number.padEnd(numberWidth)}  ` +
        `${row.status.padEnd(statusWidth)}  ${row.title}`,
    );
  }
  console.log(`\n${rows.length} ADR${rows.length === 1 ? "" : "s"}.`);
  return 0;
}

/**
 * Resolves `--supersedes` to a concrete entry id. Accepts an entry id, a bare
 * ADR number (`2`) or the documented `ADR-2` form. An unresolvable reference is
 * reported instead of being silently dropped — the engine's `supersedeAdr` is a
 * no-op when the old entry does not exist.
 */
function resolveSupersedes(
  adrs: MemoryEntry[],
  ref: string,
): { id: string } | { error: string } {
  const byId = adrs.find((e) => e.id === ref);
  if (byId) return { id: byId.id };

  const numberMatch = ref.trim().match(/^(?:adr[-_ ]?)?(\d+)$/i);
  if (numberMatch) {
    const wanted = Number(numberMatch[1]);
    const byNumber = adrs.find((e) => e.adr?.adr_number === wanted);
    if (byNumber) return { id: byNumber.id };
    return { error: `no ADR matches "${ref}" — ADR-${wanted} does not exist (see: memory adr list)` };
  }

  return {
    error: `no ADR matches "${ref}" — pass an ADR entry id or number (see: memory adr list)`,
  };
}

function adrCreate(parsed: ParsedArgs, verb: "create" | "record"): number {
  const flags = parsed.flags;

  const title = (flags["title"] ?? "").trim();
  const context = (flags["context"] ?? "").trim();
  const decision = (flags["decision"] ?? "").trim();
  const consequences = (flags["consequences"] ?? "").trim();

  const missing: string[] = [];
  if (!title) missing.push("--title");
  if (!context) missing.push("--context");
  if (!decision) missing.push("--decision");
  if (!consequences) missing.push("--consequences");
  if (missing.length > 0) {
    // Usage, not a stack trace: a missing flag is a caller mistake (exit 2).
    console.error(`Error: adr ${verb} requires ${missing.join(", ")}`);
    printUsage();
    return 2;
  }

  let status: AdrStatus | undefined;
  const statusRaw = flags["status"];
  if (statusRaw !== undefined) {
    const parsedStatus = parseStatus(statusRaw);
    if (!parsedStatus) return invalidStatus(statusRaw);
    status = parsedStatus;
  }

  let adrNumber: number | undefined;
  const numberRaw = flags["number"];
  if (numberRaw !== undefined) {
    const parsedNumber = Number(numberRaw.trim());
    if (!Number.isInteger(parsedNumber) || parsedNumber <= 0) {
      console.error(`Error: --number must be a positive integer (got "${numberRaw}")`);
      printUsage();
      return 2;
    }
    adrNumber = parsedNumber;
  }

  const ctx = requireRoot(parsed.flags);
  if (!ctx) return fail("could not resolve project root or initialize .memory directory");

  let supersedes: string | undefined;
  const supersedesRaw = (flags["supersedes"] ?? "").trim();
  if (supersedesRaw) {
    const resolved = resolveSupersedes(listAdrs(ctx.store), supersedesRaw);
    if ("error" in resolved) return fail(resolved.error);
    supersedes = resolved.id;
  }

  // Default matches the MCP tool (`memory_adr_record`), so the two surfaces
  // scope identical ADRs unless the caller says otherwise.
  const project = (flags["project"] ?? "").trim() || "architecture";

  const entry = recordAdr(ctx.store, ctx.root, {
    project,
    title,
    context_and_drivers: context
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    decision,
    consequences: parseConsequences(consequences),
    affected_files: splitList(flags["files"]),
    affected_symbols: splitList(flags["symbols"]),
    supersedes,
    status,
    adr_number: adrNumber,
    actor: "cli",
  });

  if (isTrue(flags["json"])) {
    console.log(
      JSON.stringify(
        {
          id: entry.id,
          adr_number: entry.adr?.adr_number,
          status: entry.adr?.status,
          title: entry.title,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  console.log(`recorded ${entry.id} (ADR-${entry.adr?.adr_number}, ${entry.adr?.status})`);
  return 0;
}

/**
 * `memory adr <list|create|record>`.
 *
 * Exported and synchronous so tests can call it directly, but it returns a
 * number either way — `main()` awaits it as before.
 */
export function handleAdrCommand(parsed: ParsedArgs): number {
  const [sub, ...rest] = parsed.positional;
  const subArgs: ParsedArgs = { positional: rest, flags: parsed.flags };

  switch (sub) {
    case "list":
    case "ls":
      return adrList(subArgs);
    case "create":
      return adrCreate(subArgs, "create");
    case "record":
      return adrCreate(subArgs, "record");
    default:
      if (sub) console.error(`Error: unknown adr subcommand "${sub}"`);
      printUsage();
      return 2;
  }
}
