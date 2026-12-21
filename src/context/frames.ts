/**
 * T-604: deterministic frame parser for stored originals.
 *
 * Turns structured or semi-structured original text (JSON arrays, wrapped JSON
 * arrays, JSONL/NDJSON, CSV/TSV, key=value log lines) into typed in-memory
 * tables where every row carries its original address (`$[i]`, `$.runs[i]`, or
 * `line N`). A frame is accepted only if `verifyFrameRoundTrip` finds its
 * values again in the original text.
 */

export const MAX_FRAME_BUILD_BYTES = 16 * 1024 * 1024;
const MAX_COLUMNS_PER_TABLE = 128;

export type FrameColumnType = "INTEGER" | "REAL" | "TEXT";

export interface FrameColumn {
  name: string;
  sqlName: string;
  type: FrameColumnType;
  /** True when values came from JSON booleans (stored as 0/1 INTEGER). */
  isBoolean?: boolean;
}

export interface FrameRow {
  rowIndex: number;
  address: string;
  values: Record<string, string | number | null>;
}

export interface FrameTable {
  name: string;
  sqlName: string;
  format: "json" | "jsonl" | "csv" | "tsv" | "kv_log";
  columns: FrameColumn[];
  rows: FrameRow[];
  /** Raw JSON pointer root when format === "json" (e.g. "$" or "$.runs"). */
  jsonRootPath?: string;
}

export interface FrameParseResult {
  ok: boolean;
  tables: FrameTable[];
  rejected: Array<{ name: string; reason: string }>;
  error?: string;
}

function sanitizeSqlIdentifier(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "");
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `c_${cleaned}` : cleaned;
}

function deduplicateSqlNames(names: string[], fallbackPrefix: string): string[] {
  const used = new Set<string>(["_row_index", "_address"]);
  const out: string[] = [];
  for (let i = 0; i < names.length; i++) {
    const base = sanitizeSqlIdentifier(names[i] ?? "", `${fallbackPrefix}_${i}`);
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix++}`;
    }
    used.add(candidate.toLowerCase());
    out.push(candidate);
  }
  return out;
}

function inferType(values: unknown[]): { type: FrameColumnType; isBoolean?: boolean } {
  const nonNull = values.filter((v) => v !== null && v !== undefined && v !== "");
  if (nonNull.length === 0) return { type: "TEXT" };
  if (nonNull.every((v) => typeof v === "boolean")) {
    return { type: "INTEGER", isBoolean: true };
  }
  if (
    nonNull.every(
      (v) =>
        (typeof v === "number" && Number.isInteger(v)) ||
        (typeof v === "string" && /^-?\d+$/.test(v.trim())),
    )
  ) {
    return { type: "INTEGER" };
  }
  if (
    nonNull.every(
      (v) =>
        (typeof v === "number" && Number.isFinite(v)) ||
        (typeof v === "string" && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(v.trim())),
    )
  ) {
    return { type: "REAL" };
  }
  return { type: "TEXT" };
}

function coerceCell(
  value: unknown,
  type: FrameColumnType,
  isBoolean?: boolean,
): string | number | null {
  if (value === null || value === undefined) return null;
  if (isBoolean && typeof value === "boolean") return value ? 1 : 0;
  if (type === "INTEGER") {
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
    if (typeof value === "string") {
      const t = value.trim();
      if (!t) return null;
      const n = Number(t);
      return Number.isInteger(n) ? n : null;
    }
    return null;
  }
  if (type === "REAL") {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const t = value.trim();
      if (!t) return null;
      const n = Number(t);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function buildTableFromObjects(
  name: string,
  format: FrameTable["format"],
  records: Array<{ address: string; obj: Record<string, unknown> }>,
  jsonRootPath?: string,
): FrameTable | null {
  if (records.length === 0) return null;
  const colNames: string[] = [];
  const seen = new Set<string>();
  for (const rec of records) {
    for (const key of Object.keys(rec.obj)) {
      if (!seen.has(key)) {
        seen.add(key);
        colNames.push(key);
        if (colNames.length >= MAX_COLUMNS_PER_TABLE) break;
      }
    }
    if (colNames.length >= MAX_COLUMNS_PER_TABLE) break;
  }
  if (colNames.length === 0) return null;

  const sqlNames = deduplicateSqlNames(colNames, "col");
  const columns: FrameColumn[] = colNames.map((col, idx) => {
    const inferred = inferType(records.map((r) => r.obj[col]));
    return {
      name: col,
      sqlName: sqlNames[idx]!,
      type: inferred.type,
      ...(inferred.isBoolean ? { isBoolean: true } : {}),
    };
  });

  const rows: FrameRow[] = records.map((rec, rowIndex) => {
    const values: Record<string, string | number | null> = {};
    for (const col of columns) {
      values[col.sqlName] = coerceCell(rec.obj[col.name], col.type, col.isBoolean);
    }
    return {
      rowIndex,
      address: rec.address,
      values,
    };
  });

  return {
    name,
    sqlName: sanitizeSqlIdentifier(name, "rows"),
    format,
    columns,
    rows,
    ...(jsonRootPath ? { jsonRootPath } : {}),
  };
}

function parseJsonFrames(text: string): FrameTable[] {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== "[" && trimmed[0] !== "{")) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  const tables: FrameTable[] = [];
  const isObj = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);

  if (Array.isArray(parsed)) {
    const objRows = parsed
      .map((item, idx) => (isObj(item) ? { address: `$[${idx}]`, obj: item } : null))
      .filter((item): item is { address: string; obj: Record<string, unknown> } => item !== null);
    if (objRows.length > 0) {
      const table = buildTableFromObjects("rows", "json", objRows, "$");
      if (table) tables.push(table);
    }
    return tables;
  }

  if (isObj(parsed)) {
    const usedSqlNames = new Set<string>();
    for (const [key, value] of Object.entries(parsed)) {
      if (!Array.isArray(value) || value.length === 0) continue;
      const objRows = value
        .map((item, idx) => (isObj(item) ? { address: `$.${key}[${idx}]`, obj: item } : null))
        .filter((item): item is { address: string; obj: Record<string, unknown> } => item !== null);
      if (objRows.length === 0) continue;
      const table = buildTableFromObjects(key, "json", objRows, `$.${key}`);
      if (!table) continue;
      let sqlName = table.sqlName;
      let suffix = 2;
      while (usedSqlNames.has(sqlName.toLowerCase())) {
        sqlName = `${table.sqlName}_${suffix++}`;
      }
      usedSqlNames.add(sqlName.toLowerCase());
      table.sqlName = sqlName;
      tables.push(table);
    }
    // Single flat JSON object with no nested object arrays still becomes a 1-row frame.
    if (tables.length === 0) {
      const table = buildTableFromObjects("record", "json", [{ address: "$", obj: parsed }], "$");
      if (table) tables.push(table);
    }
  }
  return tables;
}

function parseJsonlFrames(text: string): FrameTable[] {
  const lines = text.split("\n");
  const records: Array<{ address: string; obj: Record<string, unknown> }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || line[0] !== "{") continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        records.push({ address: `line ${i + 1}`, obj: parsed as Record<string, unknown> });
      }
    } catch {
      return [];
    }
  }
  if (records.length === 0) return [];
  const table = buildTableFromObjects("records", "jsonl", records);
  return table ? [table] : [];
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function parseDelimitedFrames(text: string, delimiter: "," | "\t"): FrameTable[] {
  const lines = text.split(/\r?\n/);
  const nonEmpty: Array<{ lineNo: number; raw: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.trim().length > 0) nonEmpty.push({ lineNo: i + 1, raw });
  }
  if (nonEmpty.length < 2) return [];
  const header = splitDelimitedLine(nonEmpty[0]!.raw, delimiter).map((h) => h.trim());
  if (header.length < 2 || header.some((h) => h.length === 0)) return [];

  const records: Array<{ address: string; obj: Record<string, unknown> }> = [];
  for (let i = 1; i < nonEmpty.length; i++) {
    const cells = splitDelimitedLine(nonEmpty[i]!.raw, delimiter);
    if (cells.length !== header.length) return [];
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < header.length; c++) {
      obj[header[c]!] = cells[c]!.trim();
    }
    records.push({ address: `line ${nonEmpty[i]!.lineNo}`, obj });
  }

  const format = delimiter === "\t" ? "tsv" : "csv";
  const table = buildTableFromObjects("rows", format, records);
  return table ? [table] : [];
}

const KV_PAIR_RE = /([A-Za-z_][A-Za-z0-9_.-]*)=("([^"]*)"|'([^']*)'|([^\s,;]+))/g;

function parseKvLogFrames(text: string): FrameTable[] {
  const lines = text.split(/\r?\n/);
  const records: Array<{ address: string; obj: Record<string, unknown> }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const obj: Record<string, unknown> = {};
    let pairs = 0;
    for (const m of line.matchAll(KV_PAIR_RE)) {
      const key = m[1]!;
      const value = m[3] ?? m[4] ?? m[5] ?? "";
      obj[key] = value;
      pairs++;
    }
    if (pairs >= 2) {
      records.push({ address: `line ${i + 1}`, obj });
    }
  }
  if (records.length < 2) return [];
  const table = buildTableFromObjects("logs", "kv_log", records);
  return table ? [table] : [];
}

function valuesMatchJsonCell(expected: string | number | null, rawValue: unknown, col: FrameColumn): boolean {
  if (rawValue === null || rawValue === undefined) return expected === null;
  if (col.isBoolean && typeof rawValue === "boolean") {
    return expected === (rawValue ? 1 : 0);
  }
  if (col.type === "INTEGER" && typeof rawValue === "number") {
    return expected === Math.trunc(rawValue);
  }
  if (col.type === "REAL" && typeof rawValue === "number") {
    return expected === rawValue;
  }
  if (typeof rawValue === "string") {
    if (col.type === "INTEGER" || col.type === "REAL") {
      return expected === (rawValue.trim() ? Number(rawValue.trim()) : null);
    }
    return expected === rawValue;
  }
  if (typeof rawValue === "number" || typeof rawValue === "boolean") {
    return expected === String(rawValue);
  }
  return expected === JSON.stringify(rawValue);
}

/**
 * Round-trip check: confirm every row and cell in a parsed frame actually
 * matches the original text at the row's recorded address. Rejects any frame
 * whose values were invented, corrupted, or shifted.
 */
export function verifyFrameRoundTrip(
  originalText: string,
  table: FrameTable,
): { ok: true } | { ok: false; reason: string } {
  if (table.rows.length === 0 || table.columns.length === 0) {
    return { ok: false, reason: "empty frame" };
  }

  if (table.format === "json") {
    let root: unknown;
    try {
      root = JSON.parse(originalText.trim());
    } catch {
      return { ok: false, reason: "original text is not valid JSON" };
    }
    let sourceArray: unknown[] | null = null;
    if (table.jsonRootPath === "$") {
      sourceArray = Array.isArray(root) ? root : [root];
    } else if (table.jsonRootPath?.startsWith("$.") && root && typeof root === "object" && !Array.isArray(root)) {
      const key = table.jsonRootPath.slice(2);
      const val = (root as Record<string, unknown>)[key];
      sourceArray = Array.isArray(val) ? val : null;
    }
    if (!sourceArray) {
      return { ok: false, reason: `JSON root ${table.jsonRootPath ?? "$"} not found in original` };
    }
    for (const row of table.rows) {
      const idxMatch = row.address.match(/\[(\d+)\]$/);
      const idx = idxMatch ? Number(idxMatch[1]) : 0;
      const sourceRow = sourceArray[idx];
      if (!sourceRow || typeof sourceRow !== "object" || Array.isArray(sourceRow)) {
        return { ok: false, reason: `row ${row.address} does not match an object in original JSON` };
      }
      const rec = sourceRow as Record<string, unknown>;
      for (const col of table.columns) {
        if (!valuesMatchJsonCell(row.values[col.sqlName] ?? null, rec[col.name], col)) {
          return { ok: false, reason: `value mismatch at ${row.address}.${col.name}` };
        }
      }
    }
    return { ok: true };
  }

  const lines = originalText.split(/\r?\n/);

  if (table.format === "jsonl") {
    for (const row of table.rows) {
      const m = row.address.match(/^line (\d+)$/);
      const lineNo = m ? Number(m[1]) : 0;
      const rawLine = lines[lineNo - 1];
      if (!rawLine) return { ok: false, reason: `missing ${row.address} in original` };
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawLine.trim());
      } catch {
        return { ok: false, reason: `${row.address} is not valid JSON` };
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, reason: `${row.address} is not a JSON object` };
      }
      const rec = parsed as Record<string, unknown>;
      for (const col of table.columns) {
        if (!valuesMatchJsonCell(row.values[col.sqlName] ?? null, rec[col.name], col)) {
          return { ok: false, reason: `value mismatch at ${row.address}.${col.name}` };
        }
      }
    }
    return { ok: true };
  }

  if (table.format === "csv" || table.format === "tsv") {
    const delimiter = table.format === "tsv" ? "\t" : ",";
    const headerLine = lines.find((l) => l.trim().length > 0);
    if (!headerLine) return { ok: false, reason: "missing header row in original" };
    const headers = splitDelimitedLine(headerLine, delimiter).map((h) => h.trim());
    for (const row of table.rows) {
      const m = row.address.match(/^line (\d+)$/);
      const lineNo = m ? Number(m[1]) : 0;
      const rawLine = lines[lineNo - 1];
      if (!rawLine) return { ok: false, reason: `missing ${row.address} in original` };
      const cells = splitDelimitedLine(rawLine, delimiter).map((c) => c.trim());
      for (const col of table.columns) {
        const colIdx = headers.indexOf(col.name);
        if (colIdx < 0 || colIdx >= cells.length) {
          return { ok: false, reason: `column "${col.name}" missing at ${row.address}` };
        }
        if (!valuesMatchJsonCell(row.values[col.sqlName] ?? null, cells[colIdx], col)) {
          return { ok: false, reason: `value mismatch at ${row.address}.${col.name}` };
        }
      }
    }
    return { ok: true };
  }

  // kv_log: every non-null value must appear literally on its recorded line.
  for (const row of table.rows) {
    const m = row.address.match(/^line (\d+)$/);
    const lineNo = m ? Number(m[1]) : 0;
    const rawLine = lines[lineNo - 1];
    if (!rawLine) return { ok: false, reason: `missing ${row.address} in original` };
    for (const col of table.columns) {
      const val = row.values[col.sqlName];
      if (val === null || val === undefined) continue;
      if (!rawLine.includes(`${col.name}=`) || !rawLine.includes(String(val))) {
        return { ok: false, reason: `value mismatch at ${row.address}.${col.name}` };
      }
    }
  }
  return { ok: true };
}

/**
 * Parse an original text blob into round-trip-verified typed frames.
 * Refuses inputs above `MAX_FRAME_BUILD_BYTES` (16 MB).
 */
export function parseFrames(text: string): FrameParseResult {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_FRAME_BUILD_BYTES) {
    return {
      ok: false,
      tables: [],
      rejected: [],
      error: `original is ${bytes} bytes, above the ${MAX_FRAME_BUILD_BYTES}-byte frame build cap`,
    };
  }

  const candidates: FrameTable[] = [];
  const jsonFrames = parseJsonFrames(text);
  if (jsonFrames.length > 0) {
    candidates.push(...jsonFrames);
  } else {
    const jsonlFrames = parseJsonlFrames(text);
    if (jsonlFrames.length > 0) {
      candidates.push(...jsonlFrames);
    } else {
      const tsvFrames = parseDelimitedFrames(text, "\t");
      const csvFrames = tsvFrames.length > 0 ? [] : parseDelimitedFrames(text, ",");
      if (tsvFrames.length > 0) candidates.push(...tsvFrames);
      else if (csvFrames.length > 0) candidates.push(...csvFrames);
      else candidates.push(...parseKvLogFrames(text));
    }
  }

  const tables: FrameTable[] = [];
  const rejected: Array<{ name: string; reason: string }> = [];
  for (const candidate of candidates) {
    const verified = verifyFrameRoundTrip(text, candidate);
    if (verified.ok) {
      tables.push(candidate);
    } else {
      rejected.push({ name: candidate.name, reason: verified.reason });
    }
  }

  return { ok: true, tables, rejected };
}
