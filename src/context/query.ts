/**
 * T-604: exact read-only SQL query tool over round-trip-verified frames of a
 * stored original (`memory_query`).
 *
 * Defense-in-depth read-only execution:
 *   - 16 MB frame build cap (`MAX_FRAME_BUILD_BYTES`), 1 MB SQL cap, 10 MB
 *     output value cap, and a real OS-level `SIGKILL` timeout (default 3 s) via
 *     a short-lived `:memory:` subprocess with no access to the store path.
 *   - Strict single-statement read-only SQL validator (no comments outside
 *     quotes, no chained statements, no DML/DDL/ATTACH/DETACH/writable_schema
 *     or extension/file functions).
 *   - On Node (`node:sqlite`), installs a real `setAuthorizer` callback plus
 *     `enableDefensive(true)` before executing the query.
 *   - `PRAGMA query_only = ON` enabled on both Bun and Node before execution.
 *
 * Empty SQL lists parsed tables, columns, row counts, and example queries.
 * Shortcuts: `count [condition]`, `find <col> = <value>`, `grep <text>`, and
 * `<col> contains <text>` inside any condition.
 */

import { spawnSync } from "node:child_process";
import type { Store } from "../store.ts";
import { getOriginal, missingHandleMessage, readOriginalText } from "./originals.ts";
import { markHandleRecovered } from "./meter.ts";
import { MAX_FRAME_BUILD_BYTES, parseFrames, type FrameTable } from "./frames.ts";

export const MAX_SQL_BYTES = 1 * 1024 * 1024;
export const MAX_VALUE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_QUERY_TIMEOUT_MS = 3_000;
const MAX_DISPLAY_ROWS = 500;
const MAX_DISPLAY_CHARS = 12_000;

export interface MemoryQueryRequest {
  handle: string;
  sql?: string;
  timeoutMs?: number;
}

export interface MemoryQueryResult {
  ok: boolean;
  text: string;
  error?: string;
  understoodSql?: string;
  columns?: string[];
  rows?: Array<Record<string, unknown>>;
  addresses?: string[];
  tables?: Array<{
    name: string;
    format: FrameTable["format"];
    rowCount: number;
    columns: Array<{ name: string; type: string }>;
  }>;
  truncated?: boolean;
  timedOut?: boolean;
}

const ALLOWED_PRAGMAS = new Set(["table_info", "table_list", "table_xinfo"]);
const FORBIDDEN_KEYWORDS = new Set([
  "attach",
  "detach",
  "insert",
  "update",
  "delete",
  "replace",
  "create",
  "drop",
  "alter",
  "vacuum",
  "reindex",
  "analyze",
  "begin",
  "commit",
  "rollback",
  "savepoint",
  "release",
]);
const FORBIDDEN_FUNCTIONS = new Set([
  "load_extension",
  "fts3_tokenizer",
  "writefile",
  "readfile",
  "edit",
]);
const SQL_KEYWORDS = new Set([
  "select", "from", "where", "group", "by", "order", "having", "limit", "offset",
  "as", "and", "or", "not", "in", "is", "null", "like", "glob", "between", "case",
  "when", "then", "else", "end", "distinct", "all", "union", "intersect", "except",
  "join", "inner", "left", "right", "outer", "cross", "natural", "on", "using",
  "asc", "desc", "true", "false", "cast", "exists", "escape", "with", "recursive",
  "explain", "query", "plan", "pragma", "count", "sum", "avg", "min", "max",
  "lower", "upper", "length", "substr", "substring", "trim", "ltrim", "rtrim",
  "coalesce", "ifnull", "nullif", "typeof", "abs", "round", "total", "group_concat",
  "json_extract", "instr", "printf", "collate", "nocase", "binary", "integer",
  "real", "text", "numeric", "blob",
]);

interface SqlToken {
  type: "word" | "string" | "ident" | "number" | "punct" | "op";
  raw: string;
  start: number;
  end: number;
}

function tokenizeSql(sql: string): { ok: true; tokens: SqlToken[] } | { ok: false; error: string } {
  const tokens: SqlToken[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      return { ok: false, error: "SQL comments are not allowed in memory_query" };
    }
    if (ch === "/" && sql[i + 1] === "*") {
      return { ok: false, error: "SQL comments are not allowed in memory_query" };
    }
    if (ch === "'") {
      const start = i++;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          tokens.push({ type: "string", raw: sql.slice(start, i), start, end: i });
          break;
        }
        i++;
      }
      if (tokens[tokens.length - 1]?.start !== start) {
        return { ok: false, error: "unterminated SQL string literal" };
      }
      continue;
    }
    if (ch === '"') {
      const start = i++;
      while (i < sql.length) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          tokens.push({ type: "ident", raw: sql.slice(start, i), start, end: i });
          break;
        }
        i++;
      }
      if (tokens[tokens.length - 1]?.start !== start) {
        return { ok: false, error: "unterminated quoted identifier" };
      }
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i++;
      while (i < sql.length && /[0-9.]/.test(sql[i]!)) i++;
      tokens.push({ type: "number", raw: sql.slice(start, i), start, end: i });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i++;
      while (i < sql.length && /[A-Za-z0-9_.]/.test(sql[i]!)) i++;
      tokens.push({ type: "word", raw: sql.slice(start, i), start, end: i });
      continue;
    }
    if (",();*".includes(ch)) {
      tokens.push({ type: "punct", raw: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (["!=", "<>", "<=", ">=", "||"].includes(two)) {
      tokens.push({ type: "op", raw: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if ("=<>+-/%".includes(ch)) {
      tokens.push({ type: "op", raw: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    return { ok: false, error: `unsupported character ${JSON.stringify(ch)} in SQL` };
  }
  return { ok: true, tokens };
}

/** Strict single-statement read-only validation before execution. */
export function validateReadOnlySql(rawSql: string): { ok: true; sql: string } | { ok: false; error: string } {
  const bytes = Buffer.byteLength(rawSql, "utf8");
  if (bytes > MAX_SQL_BYTES) {
    return { ok: false, error: `SQL exceeds the ${MAX_SQL_BYTES}-byte limit` };
  }
  const trimmed = rawSql.trim();
  if (!trimmed) {
    return { ok: false, error: "SQL statement is empty" };
  }
  const tok = tokenizeSql(trimmed);
  if (!tok.ok) return tok;
  const tokens = tok.tokens;
  if (tokens.length === 0) return { ok: false, error: "SQL statement is empty" };

  // Allow at most one trailing semicolon.
  const semiIndexes = tokens.map((t, idx) => (t.raw === ";" ? idx : -1)).filter((i) => i >= 0);
  if (semiIndexes.length > 1 || (semiIndexes.length === 1 && semiIndexes[0] !== tokens.length - 1)) {
    return { ok: false, error: "only a single read-only SQL statement is allowed" };
  }
  const cleanTokens = semiIndexes.length === 1 ? tokens.slice(0, -1) : tokens;
  if (cleanTokens.length === 0) return { ok: false, error: "SQL statement is empty" };
  const sql = semiIndexes.length === 1 ? trimmed.slice(0, tokens[tokens.length - 1]!.start).trim() : trimmed;

  const first = cleanTokens[0]!.raw.toLowerCase();
  if (first === "pragma") {
    const pragmaName = cleanTokens[1]?.raw.toLowerCase() ?? "";
    if (!ALLOWED_PRAGMAS.has(pragmaName)) {
      return {
        ok: false,
        error: `PRAGMA "${pragmaName || "(missing)"}" is denied; only ${[...ALLOWED_PRAGMAS].join(", ")} are allowed`,
      };
    }
    if (cleanTokens.some((t) => t.raw === "=")) {
      return { ok: false, error: "PRAGMA assignments are not allowed" };
    }
    return { ok: true, sql };
  }

  if (!["select", "with", "explain"].includes(first)) {
    return {
      ok: false,
      error: `statement "${cleanTokens[0]!.raw.toUpperCase()}" is denied; only SELECT, WITH ... SELECT, EXPLAIN, and table-info PRAGMAs are allowed`,
    };
  }

  for (let i = 0; i < cleanTokens.length; i++) {
    const t = cleanTokens[i]!;
    if (t.type !== "word") continue;
    const lower = t.raw.toLowerCase();
    if (FORBIDDEN_KEYWORDS.has(lower)) {
      return { ok: false, error: `keyword "${t.raw.toUpperCase()}" is denied in read-only memory_query` };
    }
    if (lower === "pragma") {
      return { ok: false, error: "nested PRAGMA is denied in read-only memory_query" };
    }
    if (FORBIDDEN_FUNCTIONS.has(lower) && cleanTokens[i + 1]?.raw === "(") {
      return { ok: false, error: `function "${t.raw}" is denied in read-only memory_query` };
    }
  }

  return { ok: true, sql };
}

function sqlQuoteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function escapeLike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function rewriteContainsOutsideQuotes(condition: string): string {
  const tok = tokenizeSql(condition);
  if (!tok.ok) return condition;
  const tokens = tok.tokens;
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 1; i + 1 < tokens.length; i++) {
    const mid = tokens[i]!;
    if (mid.type === "word" && mid.raw.toLowerCase() === "contains") {
      const left = tokens[i - 1]!;
      const right = tokens[i + 1]!;
      const needleRaw =
        right.type === "string"
          ? right.raw.slice(1, -1).replace(/''/g, "'")
          : right.raw;
      const pattern = `%${escapeLike(needleRaw.toLowerCase())}%`;
      replacements.push({
        start: left.start,
        end: right.end,
        text: `LOWER(${left.raw}) LIKE ${sqlQuoteString(pattern)} ESCAPE '\\'`,
      });
    }
  }
  if (replacements.length === 0) return condition;
  let out = condition;
  for (let i = replacements.length - 1; i >= 0; i--) {
    const r = replacements[i]!;
    out = out.slice(0, r.start) + r.text + out.slice(r.end);
  }
  return out;
}

function matchColumnName(
  requested: string,
  table: FrameTable,
): { ok: true; sqlName: string } | { ok: false; error: string } {
  const reqLower = requested.replace(/^"|"$/g, "").toLowerCase();
  if (reqLower === "_address" || reqLower === "_row_index") {
    return { ok: true, sqlName: reqLower };
  }
  const exact = table.columns.filter((c) => c.sqlName === requested || c.name === requested);
  if (exact.length === 1) return { ok: true, sqlName: exact[0]!.sqlName };

  const ci = table.columns.filter(
    (c) => c.sqlName.toLowerCase() === reqLower || c.name.toLowerCase() === reqLower,
  );
  if (ci.length === 1) return { ok: true, sqlName: ci[0]!.sqlName };

  const prefix = table.columns.filter(
    (c) => c.sqlName.toLowerCase().startsWith(reqLower) || c.name.toLowerCase().startsWith(reqLower),
  );
  if (prefix.length === 1) return { ok: true, sqlName: prefix[0]!.sqlName };
  if (prefix.length > 1) {
    return {
      ok: false,
      error: `ambiguous column "${requested}" — candidates: ${prefix.map((c) => c.name).join(", ")}`,
    };
  }

  const suffix = table.columns.filter((c) => {
    const origDot = c.name.toLowerCase().split(".").pop() ?? "";
    const sqlSuffix = c.sqlName.toLowerCase().split("_").pop() ?? "";
    return origDot === reqLower || sqlSuffix === reqLower || c.name.toLowerCase().endsWith(`.${reqLower}`);
  });
  if (suffix.length === 1) return { ok: true, sqlName: suffix[0]!.sqlName };
  if (suffix.length > 1) {
    return {
      ok: false,
      error: `ambiguous column "${requested}" — candidates: ${suffix.map((c) => c.name).join(", ")}`,
    };
  }

  return {
    ok: false,
    error: `unknown column "${requested}" in table "${table.sqlName}"; available: ${table.columns.map((c) => c.name).join(", ")}`,
  };
}

function choosePrimaryTable(tables: FrameTable[]): FrameTable {
  return tables[0]!;
}

/**
 * Translate query shortcuts (`count ...`, `find ...`, `grep ...`) and forgiving
 * column names / omitted FROM clause into explicit read-only SQL.
 */
export function buildUnderstoodSql(
  rawInput: string,
  tables: FrameTable[],
): { ok: true; sql: string; isAggregate: boolean; targetTable?: FrameTable } | { ok: false; error: string } {
  const input = rawInput.trim();
  if (!input) return { ok: false, error: "empty query" };
  const primary = choosePrimaryTable(tables);

  // Shortcut: grep <text>
  const grepMatch = input.match(/^grep\s+([\s\S]+)$/i);
  if (grepMatch) {
    const needle = grepMatch[1]!.trim().replace(/^['"]|['"]$/g, "");
    const pattern = sqlQuoteString(`%${escapeLike(needle.toLowerCase())}%`);
    const checks = primary.columns.map(
      (c) => `LOWER(CAST("${c.sqlName}" AS TEXT)) LIKE ${pattern} ESCAPE '\\'`,
    );
    const sql = `SELECT _address, * FROM "${primary.sqlName}" WHERE ${checks.join(" OR ")} ORDER BY _row_index ASC`;
    return { ok: true, sql, isAggregate: false, targetTable: primary };
  }

  // Shortcut: count [condition]
  const countMatch = input.match(/^count(?:\s+([\s\S]+))?$/i);
  if (countMatch) {
    const rawCond = countMatch[1]?.trim();
    if (!rawCond) {
      return {
        ok: true,
        sql: `SELECT count(*) AS count FROM "${primary.sqlName}"`,
        isAggregate: true,
        targetTable: primary,
      };
    }
    const expanded = rewriteContainsOutsideQuotes(rawCond);
    const resolved = resolveColumnsInSql(`SELECT count(*) AS count FROM "${primary.sqlName}" WHERE ${expanded}`, primary, tables);
    if (!resolved.ok) return resolved;
    return { ok: true, sql: resolved.sql, isAggregate: true, targetTable: primary };
  }

  // Shortcut: find <column> = <value> (or find <condition>)
  const findMatch = input.match(/^find\s+([\s\S]+)$/i);
  if (findMatch) {
    const rawCond = findMatch[1]!.trim();
    const eqMatch = rawCond.match(/^([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*([\s\S]+)$/);
    if (eqMatch) {
      const col = matchColumnName(eqMatch[1]!, primary);
      if (!col.ok) return col;
      const valRaw = eqMatch[2]!.trim();
      const rhs =
        (valRaw.startsWith("'") && valRaw.endsWith("'")) || /^-?\d+(\.\d+)?$/.test(valRaw)
          ? valRaw
          : sqlQuoteString(valRaw.replace(/^"|"$/g, ""));
      return {
        ok: true,
        sql: `SELECT _address, * FROM "${primary.sqlName}" WHERE "${col.sqlName}" = ${rhs} ORDER BY _row_index ASC`,
        isAggregate: false,
        targetTable: primary,
      };
    }
    const expanded = rewriteContainsOutsideQuotes(rawCond);
    const resolved = resolveColumnsInSql(
      `SELECT _address, * FROM "${primary.sqlName}" WHERE ${expanded} ORDER BY _row_index ASC`,
      primary,
      tables,
    );
    if (!resolved.ok) return resolved;
    return { ok: true, sql: resolved.sql, isAggregate: false, targetTable: primary };
  }

  // Full SQL: validate read-only BEFORE any rewriting so forbidden keywords are
  // always caught directly.
  const preCheck = validateReadOnlySql(input);
  if (!preCheck.ok) return preCheck;

  let sql = rewriteContainsOutsideQuotes(preCheck.sql);
  const firstWord = sql.match(/^([A-Za-z]+)/)?.[1]?.toLowerCase() ?? "";
  if (firstWord === "pragma" || firstWord === "explain") {
    return { ok: true, sql, isAggregate: false };
  }

  // Inject FROM <table> when a simple single-table SELECT omits FROM.
  const tok = tokenizeSql(sql);
  if (!tok.ok) return tok;
  const hasFrom = tok.tokens.some((t) => t.type === "word" && t.raw.toLowerCase() === "from");
  let targetTable = primary;
  if (!hasFrom && firstWord === "select" && tables.length === 1) {
    const insertIdx = tok.tokens.findIndex(
      (t) =>
        t.type === "word" &&
        ["where", "group", "order", "having", "limit"].includes(t.raw.toLowerCase()),
    );
    if (insertIdx >= 0) {
      const pos = tok.tokens[insertIdx]!.start;
      sql = `${sql.slice(0, pos).trimEnd()} FROM ${primary.sqlName} ${sql.slice(pos)}`;
    } else {
      sql = `${sql} FROM ${primary.sqlName}`;
    }
  } else if (hasFrom) {
    const fromIdx = tok.tokens.findIndex((t) => t.type === "word" && t.raw.toLowerCase() === "from");
    const nameTok = tok.tokens[fromIdx + 1]?.raw.replace(/^"|"$/g, "").toLowerCase();
    const matched = tables.find(
      (t) => t.sqlName.toLowerCase() === nameTok || t.name.toLowerCase() === nameTok,
    );
    if (matched) targetTable = matched;
  }

  const resolved = resolveColumnsInSql(sql, targetTable, tables);
  if (!resolved.ok) return resolved;
  const finalCheck = validateReadOnlySql(resolved.sql);
  if (!finalCheck.ok) return finalCheck;

  const isAggregate = /\b(count|sum|avg|min|max|total|group_concat)\s*\(/i.test(finalCheck.sql) || /\bgroup\s+by\b/i.test(finalCheck.sql);
  return { ok: true, sql: finalCheck.sql, isAggregate, targetTable };
}

function resolveColumnsInSql(
  sql: string,
  targetTable: FrameTable,
  tables: FrameTable[],
): { ok: true; sql: string } | { ok: false; error: string } {
  const tok = tokenizeSql(sql);
  if (!tok.ok) return tok;
  const tableNames = new Set(tables.flatMap((t) => [t.sqlName.toLowerCase(), t.name.toLowerCase()]));
  const knownCols = new Set(
    targetTable.columns.flatMap((c) => [c.sqlName.toLowerCase(), c.name.toLowerCase()]),
  );
  const aliases = new Set<string>();
  for (let i = 0; i < tok.tokens.length - 1; i++) {
    if (tok.tokens[i]!.type === "word" && tok.tokens[i]!.raw.toLowerCase() === "as") {
      aliases.add(tok.tokens[i + 1]!.raw.replace(/^"|"$/g, "").toLowerCase());
    }
  }

  const replacements: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < tok.tokens.length; i++) {
    const t = tok.tokens[i]!;
    if (t.type !== "word") continue;
    const lower = t.raw.toLowerCase();
    const prev = tok.tokens[i - 1]?.raw.toLowerCase();
    const next = tok.tokens[i + 1]?.raw;

    if (SQL_KEYWORDS.has(lower)) continue;
    if (prev === "as" || prev === "from" || prev === "join" || prev === "into") continue;
    if (next === "(") continue; // function call
    if (aliases.has(lower) || tableNames.has(lower)) continue;
    if (lower === "_address" || lower === "_row_index") continue;
    if (knownCols.has(lower)) {
      const exactCol = targetTable.columns.find((c) => c.sqlName.toLowerCase() === lower);
      if (exactCol && exactCol.sqlName !== t.raw) {
        replacements.push({ start: t.start, end: t.end, text: exactCol.sqlName });
      }
      continue;
    }

    // Attempt forgiving match (prefix / dotted suffix) only when it matches or is ambiguous.
    const match = matchColumnName(t.raw, targetTable);
    if (!match.ok) {
      // Only error on ambiguity or explicit column mismatch; leave table-qualified unknown tokens alone.
      if (match.error.startsWith("ambiguous column")) {
        return match;
      }
      continue;
    }
    if (match.sqlName !== t.raw) {
      replacements.push({ start: t.start, end: t.end, text: match.sqlName });
    }
  }

  let out = sql;
  for (let i = replacements.length - 1; i >= 0; i--) {
    const r = replacements[i]!;
    out = out.slice(0, r.start) + r.text + out.slice(r.end);
  }
  return { ok: true, sql: out };
}

/**
 * Pure SQLite authorizer callback compatible with `node:sqlite`'s
 * `DatabaseSync.setAuthorizer`. Allows only read-only actions.
 */
export function createReadOnlyAuthorizer(constants: {
  SQLITE_OK: number;
  SQLITE_DENY: number;
  SQLITE_SELECT: number;
  SQLITE_READ: number;
  SQLITE_FUNCTION: number;
  SQLITE_PRAGMA: number;
  SQLITE_RECURSIVE?: number;
}) {
  return (action: number, arg1: string | null): number => {
    if (action === constants.SQLITE_SELECT || action === constants.SQLITE_READ) {
      return constants.SQLITE_OK;
    }
    if (constants.SQLITE_RECURSIVE !== undefined && action === constants.SQLITE_RECURSIVE) {
      return constants.SQLITE_OK;
    }
    if (action === constants.SQLITE_FUNCTION) {
      const fn = (arg1 ?? "").toLowerCase();
      return FORBIDDEN_FUNCTIONS.has(fn) ? constants.SQLITE_DENY : constants.SQLITE_OK;
    }
    if (action === constants.SQLITE_PRAGMA) {
      const name = (arg1 ?? "").toLowerCase();
      return ALLOWED_PRAGMAS.has(name) ? constants.SQLITE_OK : constants.SQLITE_DENY;
    }
    return constants.SQLITE_DENY;
  };
}

/**
 * Isolated subprocess runner: loads frames into a fresh `:memory:` SQLite DB
 * with zero filesystem access, installs `setAuthorizer` on Node, enforces
 * `PRAGMA query_only = ON`, and terminates via `SIGKILL` at `timeoutMs`.
 */
const CHILD_RUNNER_SCRIPT = `
const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const isBun = typeof globalThis.Bun !== "undefined";
let rawDb;
let constants = null;
if (isBun) {
  const { Database } = require("bun:sqlite");
  rawDb = new Database(":memory:");
} else {
  const sqlite = require("node:sqlite");
  rawDb = new sqlite.DatabaseSync(":memory:");
  constants = sqlite.constants;
  if (typeof rawDb.enableDefensive === "function") rawDb.enableDefensive(true);
}
const execSql = (s) => rawDb.exec(s);
const prepareRun = (s, params) => {
  const st = isBun ? rawDb.query(s) : rawDb.prepare(s);
  if (params) st.run(...params);
  else st.run();
};
for (const table of input.tables) {
  const colDefs = [
    "_row_index INTEGER NOT NULL",
    "_address TEXT NOT NULL",
    ...table.columns.map((c) => '"' + c.sqlName.replace(/"/g, '""') + '" ' + c.type),
  ].join(", ");
  execSql('CREATE TABLE "' + table.sqlName.replace(/"/g, '""') + '" (' + colDefs + ')');
  const cols = ["_row_index", "_address", ...table.columns.map((c) => '"' + c.sqlName.replace(/"/g, '""') + '"')].join(", ");
  const qs = Array(2 + table.columns.length).fill("?").join(", ");
  const insertSql = 'INSERT INTO "' + table.sqlName.replace(/"/g, '""') + '" (' + cols + ') VALUES (' + qs + ')';
  const stmt = isBun ? rawDb.query(insertSql) : rawDb.prepare(insertSql);
  for (const row of table.rows) {
    stmt.run(row.rowIndex, row.address, ...table.columns.map((c) => row.values[c.sqlName] ?? null));
  }
}
execSql("PRAGMA query_only = ON;");
if (constants && typeof rawDb.setAuthorizer === "function") {
  const allowedPragmas = new Set(["table_info", "table_list", "table_xinfo"]);
  const forbiddenFns = new Set(["load_extension", "fts3_tokenizer", "writefile", "readfile", "edit"]);
  rawDb.setAuthorizer((action, arg1) => {
    if (action === constants.SQLITE_SELECT || action === constants.SQLITE_READ) return constants.SQLITE_OK;
    if (constants.SQLITE_RECURSIVE !== undefined && action === constants.SQLITE_RECURSIVE) return constants.SQLITE_OK;
    if (action === constants.SQLITE_FUNCTION) {
      return forbiddenFns.has(String(arg1 || "").toLowerCase()) ? constants.SQLITE_DENY : constants.SQLITE_OK;
    }
    if (action === constants.SQLITE_PRAGMA) {
      return allowedPragmas.has(String(arg1 || "").toLowerCase()) ? constants.SQLITE_OK : constants.SQLITE_DENY;
    }
    return constants.SQLITE_DENY;
  });
}
try {
  const stmt = isBun ? rawDb.query(input.sql) : rawDb.prepare(input.sql);
  const rows = stmt.all();
  const encoded = JSON.stringify({ ok: true, rows });
  if (Buffer.byteLength(encoded, "utf8") > input.maxValueBytes) {
    process.stdout.write(JSON.stringify({ ok: false, error: "query result exceeds the " + input.maxValueBytes + "-byte cap" }));
  } else {
    process.stdout.write(encoded);
  }
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, error: err && err.message ? String(err.message) : String(err) }));
} finally {
  rawDb.close();
}
`;

export function executeFramesSql(
  tables: FrameTable[],
  sql: string,
  options: { timeoutMs?: number; maxValueBytes?: number } = {},
): { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string; timedOut?: boolean } {
  const check = validateReadOnlySql(sql);
  if (!check.ok) return check;
  const timeoutMs = options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  const maxValueBytes = options.maxValueBytes ?? MAX_VALUE_BYTES;
  const payload = JSON.stringify({ tables, sql: check.sql, maxValueBytes });

  const res = spawnSync(process.execPath, ["-e", CHILD_RUNNER_SCRIPT], {
    input: payload,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: maxValueBytes + 2 * 1024 * 1024,
  });

  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT" || res.signal === "SIGKILL") {
      return {
        ok: false,
        error: `query timed out after ${timeoutMs}ms`,
        timedOut: true,
      };
    }
    if (code === "ENOBUFS") {
      return { ok: false, error: `query result exceeds the ${maxValueBytes}-byte cap` };
    }
    return { ok: false, error: res.error.message };
  }

  if (res.signal === "SIGKILL") {
    return { ok: false, error: `query timed out after ${timeoutMs}ms`, timedOut: true };
  }

  const out = (res.stdout ?? "").trim();
  if (!out) {
    const stderr = (res.stderr ?? "").trim();
    return { ok: false, error: stderr || `query runner exited with status ${res.status}` };
  }
  try {
    const parsed = JSON.parse(out) as { ok: boolean; rows?: Array<Record<string, unknown>>; error?: string };
    if (!parsed.ok) return { ok: false, error: parsed.error ?? "query failed" };
    return { ok: true, rows: parsed.rows ?? [] };
  } catch {
    return { ok: false, error: "failed to decode query runner output" };
  }
}

function formatTable(
  columns: string[],
  rows: Array<Record<string, unknown>>,
  understoodSql: string,
  addresses: string[],
): { text: string; truncated: boolean } {
  const shownRows = rows.slice(0, MAX_DISPLAY_ROWS);
  const widths = columns.map((c) => Math.min(48, Math.max(c.length, ...shownRows.map((r) => String(r[c] ?? "").length))));
  const clip = (s: string, w: number) => (s.length > w ? `${s.slice(0, Math.max(1, w - 1))}…` : s.padEnd(w));

  const lines: string[] = [];
  if (shownRows.length === 0) {
    lines.push("(0 rows)");
  } else {
    lines.push(columns.map((c, i) => clip(c, widths[i]!)).join(" | "));
    for (const row of shownRows) {
      lines.push(columns.map((c, i) => clip(String(row[c] ?? ""), widths[i]!)).join(" | "));
    }
  }
  const truncated = rows.length > shownRows.length;
  if (truncated) {
    lines.push(`[showing ${shownRows.length} of ${rows.length} rows; add LIMIT or narrow WHERE]`);
  }
  if (addresses.length > 0 && !columns.includes("_address")) {
    const preview = addresses.slice(0, 10).join(", ");
    lines.push(`[addresses: ${preview}${addresses.length > 10 ? `, … (${addresses.length} total)` : ""}]`);
  }
  lines.push(`[query understood as: ${understoodSql}]`);

  let text = lines.join("\n");
  if (text.length > MAX_DISPLAY_CHARS) {
    text = `${text.slice(0, MAX_DISPLAY_CHARS)}\n[output truncated at ${MAX_DISPLAY_CHARS} characters; narrow the query]\n[query understood as: ${understoodSql}]`;
    return { text, truncated: true };
  }
  return { text, truncated };
}

function formatSchemaListing(handle: string, tables: FrameTable[]): string {
  const lines: string[] = [`[tables in ${handle}]`];
  for (const t of tables) {
    const cols = t.columns.map((c) => `${c.sqlName} (${c.type})`).join(", ");
    lines.push(`- ${t.sqlName} [${t.format}, ${t.rows.length} row(s)]: ${cols}`);
  }
  const first = tables[0]!;
  const col = first.columns[0]?.sqlName ?? "col";
  lines.push("");
  lines.push("Examples:");
  lines.push(`  memory_query(handle='${handle}', sql="SELECT * FROM ${first.sqlName} LIMIT 10")`);
  lines.push(`  memory_query(handle='${handle}', sql="count")`);
  lines.push(`  memory_query(handle='${handle}', sql="find ${col} = value")`);
  lines.push(`  memory_query(handle='${handle}', sql="grep error")`);
  return lines.join("\n");
}

/**
 * Run an exact read-only query against a stored original's verified frames.
 */
export function queryOriginal(store: Store, req: MemoryQueryRequest): MemoryQueryResult {
  const handle = typeof req.handle === "string" ? req.handle.trim() : "";
  if (!/^[0-9a-f]{16}$/.test(handle)) {
    return {
      ok: false,
      text: "",
      error: `handle must be 16 lowercase hex characters; got ${JSON.stringify(req.handle ?? "")}`,
    };
  }
  const row = getOriginal(store, handle);
  const text = row ? readOriginalText(store, handle) : null;
  if (!row || text === null) {
    return { ok: false, text: "", error: missingHandleMessage(store, handle) };
  }
  try {
    markHandleRecovered(store, handle);
  } catch {}

  const parsed = parseFrames(text);
  if (!parsed.ok) {
    return { ok: false, text: "", error: parsed.error ?? `could not build frames (limit ${MAX_FRAME_BUILD_BYTES} bytes)` };
  }
  if (parsed.tables.length === 0) {
    const rej = parsed.rejected.length > 0
      ? ` Rejected frames: ${parsed.rejected.map((r) => `${r.name} (${r.reason})`).join("; ")}.`
      : "";
    return {
      ok: false,
      text: "",
      error: `no verifiable structured frames found in ${handle}.${rej} Use memory_more(handle='${handle}', grep='...') for plain text.`,
    };
  }

  const rawSql = (req.sql ?? "").trim();
  if (!rawSql) {
    return {
      ok: true,
      text: formatSchemaListing(handle, parsed.tables),
      tables: parsed.tables.map((t) => ({
        name: t.sqlName,
        format: t.format,
        rowCount: t.rows.length,
        columns: t.columns.map((c) => ({ name: c.sqlName, type: c.type })),
      })),
    };
  }

  const understood = buildUnderstoodSql(rawSql, parsed.tables);
  if (!understood.ok) {
    return { ok: false, text: "", error: understood.error };
  }

  const exec = executeFramesSql(parsed.tables, understood.sql, { timeoutMs: req.timeoutMs });
  if (!exec.ok) {
    return { ok: false, text: "", error: exec.error, timedOut: exec.timedOut };
  }

  const cleanedRows = exec.rows.map((r) => {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      if (k === "_row_index") continue;
      copy[k] = v;
    }
    return copy;
  });
  const addresses = cleanedRows
    .map((r) => (typeof r._address === "string" ? r._address : null))
    .filter((a): a is string => a !== null);

  const displayRows = cleanedRows.map((r) => {
    const copy = { ...r };
    delete copy._address;
    return copy;
  });
  const columns =
    displayRows.length > 0
      ? Object.keys(displayRows[0]!)
      : understood.targetTable
        ? understood.targetTable.columns.map((c) => c.sqlName)
        : [];
  const finalRows = columns.length > 0 ? displayRows : cleanedRows;
  const finalCols = columns.length > 0 ? columns : Object.keys(cleanedRows[0] ?? {});
  const formatted = formatTable(finalCols, finalRows, understood.sql, addresses);

  return {
    ok: true,
    text: formatted.text,
    understoodSql: understood.sql,
    columns: finalCols,
    rows: finalRows,
    addresses,
    truncated: formatted.truncated,
  };
}
