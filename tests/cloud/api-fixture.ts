/** Deterministic in-memory API harness shared by the cloud entrypoint tests. */
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { InMemoryAuthCache, InMemoryAuthStore } from '../../src/auth/index.ts';
import { type AuthContext } from '../../src/contracts/auth.ts';
import { CloudError } from '../../src/contracts/errors.ts';
import type { RenderWorkerHealth } from '../../src/contracts/events.ts';
import type { HeadObjectResult, ObjectStreamResult, PresignGetOptions, PresignPutOptions, StoragePort } from '../../src/contracts/storage.ts';
import type { Database } from '../../src/db/client.ts';
import * as schema from '../../src/db/schema/index.ts';
import { createApiApp, type ApiEventBusPort, type ApiQueuesPort, type CreateApiAppDeps } from '../../src/entrypoints/api.ts';
import { parseConfig, type AppConfig } from '../../src/infra/config.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { InMemoryMcpSessionStore } from '../../src/mcp/index.ts';
import { MockModelGateway } from '../../src/services/mock-model-adapter.ts';
import type { WelcomeBootstrapService } from '../../src/services/welcome-bootstrap.ts';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const SILENT_LOGGER = createLogger({ level: 'error' });

// ---------------------------------------------------------------------------
// Deterministic In-Memory Drizzle PG + S3 + Redis + BullMQ Test Harness
// ---------------------------------------------------------------------------

export type Row = Record<string, unknown>;
export const UUID_TABLES = new Set([
  'workspaces',
  'sessions',
  'projects',
  'work_rounds',
  'project_versions',
  'project_history_entries',
  'assets',
  'asset_versions',
  'upload_tickets',
  'jobs',
]);

export class ApiTestPgClient {
  readonly tables = new Map<string, Row[]>();
  private snap: Map<string, Row[]> | null = null;

  constructor() {
    for (const table of [
      'workspaces',
      'sessions',
      'session_messages',
      'projects',
      'project_grants',
      'work_rounds',
      'project_files',
      'project_versions',
      'project_version_files',
      'project_history_entries',
      'workspace_blobs',
      'project_briefs',
      'project_brief_versions',
      'brief_analyses',
      'film_decisions',
      'memory_settings',
      'memory_preferences',
      'memory_removals',
      'catalog_templates',
      'catalog_template_files',
      'assets',
      'asset_versions',
      'upload_tickets',
      'jobs',
      'idempotency_receipts',
    ]) {
      this.tables.set(table, []);
    }
  }

  seed(table: string, row: Row): void {
    this.tables.get(table)!.push({ ...row });
  }

  rows(table: string): Row[] {
    return this.tables.get(table)!;
  }

  async query(
    config: string | { text: string; rowMode?: string },
    params: unknown[] = [],
  ): Promise<{ rows: unknown[] }> {
    const sqlText = (typeof config === 'string' ? config : config.text).trim();
    const rowMode = typeof config === 'string' ? undefined : config.rowMode;
    const upper = sqlText.toUpperCase();

    if (upper === 'SELECT 1') {
      return { rows: [rowMode === 'array' ? [1] : { '?column?': 1 }] };
    }
    if (upper === 'BEGIN' || upper.startsWith('BEGIN ')) {
      this.snap = new Map(
        [...this.tables.entries()].map(([k, v]) => [k, v.map((r) => structuredClone(r))]),
      );
      return { rows: [] };
    }
    if (upper === 'COMMIT') {
      this.snap = null;
      return { rows: [] };
    }
    if (upper === 'ROLLBACK') {
      if (this.snap) {
        this.tables.clear();
        for (const [k, v] of this.snap) this.tables.set(k, v);
        this.snap = null;
      }
      return { rows: [] };
    }
    if (upper.startsWith('SELECT ')) return this.select(sqlText, params, rowMode);
    if (upper.startsWith('INSERT INTO ')) return this.insert(sqlText, params, rowMode);
    if (upper.startsWith('UPDATE ')) return this.update(sqlText, params, rowMode);
    if (upper.startsWith('DELETE FROM ')) return this.del(sqlText, params, rowMode);
    throw new Error(`Unsupported SQL in ApiTestPgClient: ${sqlText}`);
  }

  private select(sqlText: string, params: unknown[], rowMode?: string): { rows: unknown[] } {
    const cleaned = sqlText.replace(/\s+for\s+update\s*$/i, '').trim();
    const m = /^select\s+([\s\S]+?)\s+from\s+"([^"]+)"([\s\S]*)$/i.exec(cleaned);
    if (!m) throw new Error(`Unsupported SELECT: ${sqlText}`);
    const selectList = m[1].trim();
    const table = m[2];
    let rem = m[3].trim();
    let limit: number | null = null;
    let offset = 0;
    let order = '';
    let where = '';

    const offM = /\s+offset\s+(\$\d+|\d+)\s*$/i.exec(rem);
    if (offM) {
      offset = offM[1].startsWith('$') ? Number(params[Number(offM[1].slice(1)) - 1]) : Number(offM[1]);
      rem = rem.slice(0, offM.index).trim();
    }
    const limM = /\s+limit\s+(\$\d+|\d+)\s*$/i.exec(rem);
    if (limM) {
      limit = limM[1].startsWith('$') ? Number(params[Number(limM[1].slice(1)) - 1]) : Number(limM[1]);
      rem = rem.slice(0, limM.index).trim();
    }
    const ordM = /\s+order\s+by\s+([\s\S]+)$/i.exec(rem);
    if (ordM) {
      order = ordM[1].trim();
      rem = rem.slice(0, ordM.index).trim();
    }
    const whereIdx = findKw(rem, 'where');
    const joinsClause = whereIdx >= 0 ? rem.slice(0, whereIdx).trim() : /^left\s+/i.test(rem) ? rem : '';
    if (whereIdx >= 0) where = rem.slice(whereIdx + 5).trim();

    if (joinsClause) {
      const joins: { table: string; on: string }[] = [];
      let jc = joinsClause;
      while (jc) {
        const jm = /^left\s+(?:outer\s+)?join\s+"([^"]+)"\s+on\s+/i.exec(jc);
        if (!jm) throw new Error(`Unsupported JOIN: ${sqlText}`);
        const joinTable = jm[1];
        const afterOn = jc.slice(jm[0].length);
        const nextJoinIdx = findKw(afterOn, 'left');
        const onExpr = nextJoinIdx >= 0 ? afterOn.slice(0, nextJoinIdx).trim() : afterOn.trim();
        joins.push({ table: joinTable, on: onExpr });
        jc = nextJoinIdx >= 0 ? afterOn.slice(nextJoinIdx).trim() : '';
      }
      let combined: Map<string, Row | null>[] = this.rows(table).map((r) => new Map([[table, r]]));
      for (const j of joins) {
        const next: Map<string, Row | null>[] = [];
        for (const rowMap of combined) {
          let found = false;
          for (const candidate of this.rows(j.table)) {
            const merged = new Map(rowMap);
            merged.set(j.table, candidate);
            if (evalJoinedW(merged, j.on, params)) {
              next.push(merged);
              found = true;
            }
          }
          if (!found) {
            const merged = new Map(rowMap);
            merged.set(j.table, null);
            next.push(merged);
          }
        }
        combined = next;
      }
      if (where) combined = combined.filter((rowMap) => evalJoinedW(rowMap, where, params));
      if (offset > 0) combined = combined.slice(offset);
      if (limit !== null) combined = combined.slice(0, limit);
      const specs = splitTop(selectList, ',').map(qualifiedCol);
      const out = combined.map((rowMap) =>
        rowMode === 'array'
          ? specs.map((s) => (s.table ? rowMap.get(s.table)?.[s.col] : rowMap.get(table)?.[s.col]) ?? null)
          : Object.fromEntries(
              specs.map((s) => [s.col, (s.table ? rowMap.get(s.table)?.[s.col] : rowMap.get(table)?.[s.col]) ?? null]),
            ),
      );
      return { rows: out };
    }

    let matched = this.rows(table).filter((r) => (where ? evalW(r, where, params) : true));
    if (/^COALESCE\s*\(\s*MAX\s*\(/i.test(selectList)) {
      const col = /MAX\s*\(\s*"([^"]+)"\s*\)/i.exec(selectList)![1];
      const maxVal = matched.reduce((acc, r) => Math.max(acc, Number(r[col] ?? 0)), 0);
      return { rows: [rowMode === 'array' ? [maxVal] : { maxVal }] };
    }
    if (/^count\s*\(/i.test(selectList)) {
      return { rows: [rowMode === 'array' ? [matched.length] : { count: matched.length }] };
    }
    if (order) {
      const specs = splitTop(order, ',').map((p) => {
        const parts = p.trim().split(/\s+/);
        return { col: colName(parts[0]), dir: parts[1]?.toLowerCase() === 'desc' ? -1 : 1 };
      });
      matched = [...matched].sort((a, b) => {
        for (const s of specs) {
          const av = sortVal(a[s.col]);
          const bv = sortVal(b[s.col]);
          if (av < bv) return -s.dir;
          if (av > bv) return s.dir;
        }
        return 0;
      });
    }
    if (offset > 0) matched = matched.slice(offset);
    if (limit !== null) matched = matched.slice(0, limit);
    const cols = splitTop(selectList, ',').map(colName);
    return { rows: fmtRows(matched, cols, rowMode) };
  }

  private insert(sqlText: string, params: unknown[], rowMode?: string): { rows: unknown[] } {
    const retM = /\s+returning\s+([\s\S]+)$/i.exec(sqlText);
    const retCols = retM ? splitTop(retM[1], ',').map(colName) : null;
    const noRet = retM ? sqlText.slice(0, retM.index).trim() : sqlText;
    const confM = /\s+on\s+conflict\s*\(([^)]+)\)\s+do\s+(nothing|update\s+set\s+([\s\S]+))$/i.exec(noRet);
    const target = confM ? splitTop(confM[1], ',').map(colName) : null;
    const doNothing = Boolean(confM && confM[2].toLowerCase() === 'nothing');
    let setC = '';
    let whereC = '';
    if (confM && confM[3]) {
      const idx = findKw(confM[3].trim(), 'where');
      setC = idx >= 0 ? confM[3].trim().slice(0, idx).trim() : confM[3].trim();
      whereC = idx >= 0 ? confM[3].trim().slice(idx + 5).trim() : '';
    }
    const base = confM ? noRet.slice(0, confM.index).trim() : noRet;
    const hM = /^insert\s+into\s+"([^"]+)"\s*\(([^)]+)\)\s+values\s+([\s\S]+)$/i.exec(base);
    if (!hM) throw new Error(`Unsupported INSERT: ${sqlText}`);
    const table = hM[1];
    const cols = splitTop(hM[2], ',').map(colName);
    const tuples = splitTuples(hM[3].trim());
    const rows = this.rows(table);
    const out: Row[] = [];

    for (const tuple of tuples) {
      const exprs = splitTop(tuple, ',');
      const row: Row = {};
      for (let i = 0; i < cols.length; i++) {
        row[cols[i]] = evalInsVal(table, cols[i], exprs[i].trim(), params);
      }
      if (UUID_TABLES.has(table) && !row.id) row.id = randomUUID();
      if (table === 'projects') {
        if (!row.artifact_id) row.artifact_id = randomUUID();
        if (row.asset_name_allocations === undefined) row.asset_name_allocations = {};
        if (row.reviews === undefined) row.reviews = [];
        if (row.trashed === undefined) row.trashed = false;
        if (row.trashed_at === undefined) row.trashed_at = null;
      }
      if (table === 'workspace_blobs' && !row.gc_state) row.gc_state = 'active';
      if (target) {
        const existing = rows.find((r) => target.every((k) => r[k] === row[k]));
        if (existing) {
          if (doNothing) continue;
          if (whereC && !evalW(existing, whereC, params)) continue;
          applySet(existing, setC, params);
          out.push(existing);
          continue;
        }
      }
      rows.push(row);
      out.push(row);
    }
    return { rows: retCols ? fmtRows(out, retCols, rowMode) : [] };
  }

  private update(sqlText: string, params: unknown[], rowMode?: string): { rows: unknown[] } {
    const retM = /\s+returning\s+([\s\S]+)$/i.exec(sqlText);
    const retCols = retM ? splitTop(retM[1], ',').map(colName) : null;
    const noRet = retM ? sqlText.slice(0, retM.index).trim() : sqlText;
    const m = /^update\s+"([^"]+)"\s+set\s+([\s\S]+)$/i.exec(noRet);
    if (!m) throw new Error(`Unsupported UPDATE: ${sqlText}`);
    const table = m[1];
    const body = m[2].trim();
    const wIdx = findKw(body, 'where');
    const setC = wIdx >= 0 ? body.slice(0, wIdx).trim() : body;
    const whereC = wIdx >= 0 ? body.slice(wIdx + 5).trim() : '';
    const matched = this.rows(table).filter((r) => (whereC ? evalW(r, whereC, params) : true));
    for (const r of matched) applySet(r, setC, params);
    return { rows: retCols ? fmtRows(matched, retCols, rowMode) : [] };
  }

  private del(sqlText: string, params: unknown[], rowMode?: string): { rows: unknown[] } {
    const retM = /\s+returning\s+([\s\S]+)$/i.exec(sqlText);
    const retCols = retM ? splitTop(retM[1], ',').map(colName) : null;
    const noRet = retM ? sqlText.slice(0, retM.index).trim() : sqlText;
    const m = /^delete\s+from\s+"([^"]+)"(?:\s+where\s+([\s\S]+))?$/i.exec(noRet);
    if (!m) throw new Error(`Unsupported DELETE: ${sqlText}`);
    const table = m[1];
    const whereC = m[2]?.trim() ?? '';
    const kept: Row[] = [];
    const removed: Row[] = [];
    for (const r of this.rows(table)) {
      if (!whereC || evalW(r, whereC, params)) removed.push(r);
      else kept.push(r);
    }
    this.tables.set(table, kept);
    return { rows: retCols ? fmtRows(removed, retCols, rowMode) : [] };
  }
}

export function colName(expr: string): string {
  const m = [...expr.trim().replace(/\s+as\s+"[^"]+"$/i, '').matchAll(/"([^"]+)"/g)];
  return m.length > 0 ? m[m.length - 1][1] : expr.trim();
}
export function qualifiedCol(expr: string): { table?: string; col: string } {
  const trimmed = expr.trim().replace(/\s+as\s+"[^"]+"$/i, '').trim();
  const m = [...trimmed.matchAll(/"([^"]+)"/g)];
  if (m.length >= 2) return { table: m[m.length - 2][1], col: m[m.length - 1][1] };
  return { col: m.length === 1 ? m[0][1] : trimmed };
}
export function evalJoinedOperand(rowMap: Map<string, Row | null>, expr: string, params: unknown[]): unknown {
  const t = expr.trim();
  const qm = /^"([^"]+)"\."([^"]+)"$/.exec(t);
  if (qm) return rowMap.get(qm[1])?.[qm[2]] ?? null;
  return evalSc(t, params);
}
export function evalJoinedW(rowMap: Map<string, Row | null>, raw: string, params: unknown[]): boolean {
  const terms = splitAnd(stripP(raw));
  if (terms.length > 1) return terms.every((t) => evalJoinedW(rowMap, t, params));
  const term = stripP(terms[0]);
  let m: RegExpExecArray | null;
  if ((m = /^([\s\S]+?)\s+is\s+null$/i.exec(term))) return evalJoinedOperand(rowMap, m[1], params) == null;
  if ((m = /^([\s\S]+?)\s+is\s+not\s+null$/i.exec(term))) return evalJoinedOperand(rowMap, m[1], params) != null;
  if ((m = /^([\s\S]+?)\s+in\s*\(([\s\S]+)\)$/i.exec(term))) {
    const lv = evalJoinedOperand(rowMap, m[1], params);
    return lv != null && splitTop(m[2], ',').map((v) => evalJoinedOperand(rowMap, v, params)).includes(lv);
  }
  if ((m = /^([\s\S]+?)\s*=\s*([\s\S]+)$/.exec(term))) {
    const lv = evalJoinedOperand(rowMap, m[1], params);
    const rv = evalJoinedOperand(rowMap, m[2], params);
    return lv !== null && rv !== null && lv === rv;
  }
  throw new Error(`Unsupported joined WHERE: ${term}`);
}
export function splitTop(input: string, sep: string): string[] {
  const out: string[] = [];
  let d = 0, sq = false, dq = false, st = 0;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === "'" && !dq) sq = !sq;
    else if (c === '"' && !sq) dq = !dq;
    else if (!sq && !dq) {
      if (c === '(') d++;
      else if (c === ')') d--;
      else if (d === 0 && input.slice(i, i + sep.length) === sep) {
        out.push(input.slice(st, i));
        st = i + sep.length;
        i += sep.length - 1;
      }
    }
  }
  out.push(input.slice(st));
  return out;
}
export function splitTuples(input: string): string[] {
  const out: string[] = [];
  let d = 0, sq = false, dq = false, st = -1;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === "'" && !dq) sq = !sq;
    else if (c === '"' && !sq) dq = !dq;
    else if (!sq && !dq) {
      if (c === '(') { if (d === 0) st = i + 1; d++; }
      else if (c === ')') { d--; if (d === 0 && st >= 0) { out.push(input.slice(st, i)); st = -1; } }
    }
  }
  return out;
}
export function findKw(input: string, kw: string): number {
  const lo = input.toLowerCase();
  let d = 0, sq = false, dq = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === "'" && !dq) sq = !sq;
    else if (c === '"' && !sq) dq = !dq;
    else if (!sq && !dq) {
      if (c === '(') d++;
      else if (c === ')') d--;
      else if (
        d === 0 &&
        lo.slice(i, i + kw.length) === kw &&
        (i === 0 || /\s/.test(input[i - 1])) &&
        (i + kw.length === input.length || /\s/.test(input[i + kw.length]))
      ) return i;
    }
  }
  return -1;
}
export function evalSc(expr: string, params: unknown[]): unknown {
  const t = expr.trim();
  if (/^\$\d+$/.test(t)) {
    const v = params[Number(t.slice(1)) - 1];
    if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('['))) {
      try { return JSON.parse(v); } catch { return v; }
    }
    return v;
  }
  if (/^null$/i.test(t)) return null;
  if (/^true$/i.test(t)) return true;
  if (/^false$/i.test(t)) return false;
  if (/^now\(\)$/i.test(t)) return new Date().toISOString();
  if (/^'([^']*)'$/.test(t)) return t.slice(1, -1);
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return t;
}
export function evalInsVal(table: string, col: string, expr: string, params: unknown[]): unknown {
  if (/^default$/i.test(expr)) {
    if (col === 'id' && UUID_TABLES.has(table)) return randomUUID();
    if (col === 'artifact_id') return randomUUID();
    if (col.endsWith('_at') || col === 'started_at' || col === 'ended_at') return new Date().toISOString();
    if (col === 'expires_at') return new Date(Date.now() + 86_400_000).toISOString();
    if (['pinned', 'undone', 'trashed', 'remote_terminal', 'save_pending'].includes(col)) return false;
    if (['current_version_number', 'current_history_seq', 'progress'].includes(col)) return 0;
    if (['asset_name_allocations', 'input_payload', 'default_models'].includes(col)) return {};
    if (col === 'reviews') return [];
    if (col === 'gc_state') return 'active';
    if (col === 'state') return table === 'jobs' ? 'queued' : 'pending';
    if (col === 'mode') return 'motion';
    return null;
  }
  return evalSc(expr, params);
}
export function stripP(s: string): string {
  let out = s.trim();
  while (out.startsWith('(') && out.endsWith(')')) {
    let d = 0, ok = true;
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i] === '(') d++;
      else if (out[i] === ')') d--;
      if (d === 0) { ok = false; break; }
    }
    if (!ok) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}
export function splitAnd(expr: string): string[] {
  const parts: string[] = [];
  let d = 0, sq = false, dq = false, st = 0;
  const lo = expr.toLowerCase();
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'" && !dq) sq = !sq;
    else if (c === '"' && !sq) dq = !dq;
    else if (!sq && !dq) {
      if (c === '(') d++;
      else if (c === ')') d--;
      else if (
        d === 0 &&
        lo.slice(i, i + 3) === 'and' &&
        i > 0 && /\s/.test(expr[i - 1]) &&
        i + 3 < expr.length && /\s/.test(expr[i + 3])
      ) {
        parts.push(expr.slice(st, i).trim());
        st = i + 3;
        i += 2;
      }
    }
  }
  parts.push(expr.slice(st).trim());
  return parts;
}
export function evalW(row: Row, raw: string, params: unknown[]): boolean {
  const terms = splitAnd(stripP(raw));
  if (terms.length > 1) return terms.every((t) => evalW(row, t, params));
  const term = stripP(terms[0]);
  let m: RegExpExecArray | null;
  if ((m = /^([\s\S]+?)\s+is\s+null$/i.exec(term))) return row[colName(m[1])] == null;
  if ((m = /^([\s\S]+?)\s+is\s+not\s+null$/i.exec(term))) return row[colName(m[1])] != null;
  if ((m = /^([\s\S]+?)\s+in\s*\(([\s\S]+)\)$/i.exec(term))) {
    return splitTop(m[2], ',').map((v) => evalSc(v, params)).includes(row[colName(m[1])]);
  }
  if ((m = /^([\s\S]+?)\s*>=\s*([\s\S]+)$/.exec(term))) return sortVal(row[colName(m[1])]) >= sortVal(evalSc(m[2], params));
  if ((m = /^([\s\S]+?)\s*>\s*([\s\S]+)$/.exec(term))) return sortVal(row[colName(m[1])]) > sortVal(evalSc(m[2], params));
  if ((m = /^([\s\S]+?)\s*<\s*([\s\S]+)$/.exec(term))) return sortVal(row[colName(m[1])]) < sortVal(evalSc(m[2], params));
  if ((m = /^([\s\S]+?)\s*=\s*([\s\S]+)$/.exec(term))) return row[colName(m[1])] === evalSc(m[2], params);
  throw new Error(`Unsupported WHERE: ${term}`);
}
export function applySet(row: Row, setC: string, params: unknown[]): void {
  for (const a of splitTop(setC, ',')) {
    const eq = a.indexOf('=');
    if (eq < 0) continue;
    const col = colName(a.slice(0, eq));
    const rhs = a.slice(eq + 1).trim();
    let m: RegExpExecArray | null;
    if ((m = /"ref_count"\s*\+\s*(\$\d+)/i.exec(rhs))) {
      row[col] = Number(row.ref_count ?? 0) + Number(evalSc(m[1], params));
    } else if (!/^CASE\b/i.test(rhs) && (m = /"ref_count"\s*-\s*(\$\d+)/i.exec(rhs))) {
      row[col] = Number(row.ref_count ?? 0) - Number(evalSc(m[1], params));
    } else if (/CASE\s+WHEN[\s\S]*?"ref_count"/i.test(rhs)) {
      row[col] = Number(row.ref_count ?? 0) === 0 ? new Date().toISOString() : null;
    } else if ((m = /COALESCE\([\s\S]*?"metadata"[\s\S]*?\)\s*\|\|\s*(\$\d+)::jsonb/i.exec(rhs))) {
      const inc = evalSc(m[1], params);
      row[col] = { ...((row[col] as Record<string, unknown>) ?? {}), ...((inc as Record<string, unknown>) ?? {}) };
    } else {
      row[col] = evalSc(rhs, params);
    }
  }
}
export function sortVal(v: unknown): string | number {
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return Date.parse(v);
  return String(v ?? '');
}
export function fmtRows(rows: readonly Row[], cols: readonly string[], rowMode?: string): unknown[] {
  return rows.map((r) =>
    rowMode === 'array'
      ? cols.map((c) => r[c] ?? null)
      : Object.fromEntries(cols.map((c) => [c, r[c] ?? null])),
  );
}

export class InMemoryStorage implements StoragePort {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();

  async putObject(key: string, body: Buffer | Uint8Array | Readable | string, contentType: string): Promise<void> {
    let buf: Buffer;
    if (Buffer.isBuffer(body)) {
      buf = Buffer.from(body);
    } else if (typeof body === 'string') {
      buf = Buffer.from(body, 'utf8');
    } else if (body instanceof Uint8Array) {
      buf = Buffer.from(body);
    } else {
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
      buf = Buffer.concat(chunks);
    }
    this.objects.set(key, { body: buf, contentType });
  }

  async putBlobIfAbsent(key: string, body: Buffer, contentType: string): Promise<{ uploaded: boolean }> {
    if (this.objects.has(key)) return { uploaded: false };
    this.objects.set(key, { body: Buffer.from(body), contentType });
    return { uploaded: true };
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const found = this.objects.get(key);
    if (!found) throw new Error(`NoSuchKey: ${key}`);
    return Buffer.from(found.body);
  }

  async getObjectStream(key: string): Promise<ObjectStreamResult> {
    const buf = await this.getObjectBuffer(key);
    return { stream: Readable.from([buf]), contentLength: buf.byteLength };
  }

  async headObject(key: string): Promise<HeadObjectResult | null> {
    const found = this.objects.get(key);
    if (!found) return null;
    const sha = createHash('sha256').update(found.body).digest('hex');
    return {
      contentLength: found.body.byteLength,
      contentType: found.contentType,
      etag: `"${sha}"`,
    };
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async deletePrefix(prefix: string): Promise<number> {
    let count = 0;
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(prefix)) {
        this.objects.delete(key);
        count++;
      }
    }
    return count;
  }

  async presignPut(key: string, _opts: PresignPutOptions): Promise<string> {
    return `https://s3.local.test/${encodeURIComponent(key)}?sig=put`;
  }

  async presignGet(key: string, opts?: PresignGetOptions): Promise<string> {
    const query = opts?.responseContentType
      ? `&ct=${encodeURIComponent(opts.responseContentType)}`
      : '';
    return `https://s3.local.test/${encodeURIComponent(key)}?sig=get${query}`;
  }

  async ensureBucketAndCors(): Promise<void> {}
}

export class InMemoryEventBus implements ApiEventBusPort {
  readonly published: Array<{ channel: string; payload: unknown }> = [];
  workersHealth: RenderWorkerHealth[] = [
    {
      workerId: 'render-worker-1',
      ffmpeg: true,
      ffprobe: true,
      chromium: true,
      concurrency: 2,
      activeJobs: 0,
      updatedAt: Date.now(),
    },
  ];
  healthy = true;
  private readonly channels = new Map<string, Set<(payload: unknown, ch: string) => void>>();

  async publish(channel: string, payload: unknown): Promise<number> {
    this.published.push({ channel, payload });
    const listeners = this.channels.get(channel);
    if (!listeners) return 0;
    for (const listener of listeners) listener(payload, channel);
    return listeners.size;
  }

  async subscribe(
    channel: string,
    listener: (payload: unknown, channel: string) => void,
  ): Promise<() => Promise<void>> {
    let bucket = this.channels.get(channel);
    if (!bucket) {
      bucket = new Set();
      this.channels.set(channel, bucket);
    }
    bucket.add(listener);
    return async () => {
      bucket?.delete(listener);
    };
  }

  async getRenderWorkersHealth(): Promise<RenderWorkerHealth[]> {
    return this.workersHealth;
  }

  async checkHealth(): Promise<boolean> {
    return this.healthy;
  }
}

export function createFakeQueues(): { queues: ApiQueuesPort; enqueued: Array<{ queue: string; payload: unknown }> } {
  const enqueued: Array<{ queue: string; payload: unknown }> = [];
  const fakeQueue = {
    async getJob() {
      return null;
    },
  };
  const queues = {
    renderExport: fakeQueue as unknown as ApiQueuesPort['renderExport'],
    async enqueueMediaIngest(payload: unknown) {
      enqueued.push({ queue: 'media-ingest', payload });
      return { id: randomUUID() } as never;
    },
    async enqueueMediaGenerate(_name: string, payload: unknown) {
      enqueued.push({ queue: 'media-generate', payload });
      return { id: randomUUID() } as never;
    },
    async enqueueRenderExport(payload: unknown) {
      enqueued.push({ queue: 'render-export', payload });
      return { id: randomUUID() } as never;
    },
  } as unknown as ApiQueuesPort;
  return { queues, enqueued };
}

export function makeConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: 'test',
    WORKER_ROLE: 'api',
    APP_PUBLIC_ORIGIN: 'https://motion.example.test',
    AUTH_MODE: 'dev',
    DEV_PAT: 'om_pat_devlocal_123456789012345678901234',
    OIDC_ISSUER: 'https://idp.example.test',
    OIDC_CLIENT_ID: 'openmotion-cloud-client',
    OIDC_CLIENT_SECRET: 'ephemeral-test-client-secret',
    SESSION_SECRET: '0'.repeat(32),
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
    ...overrides,
  });
}

export function createApiFixture(overrides: {
  config?: Record<string, string | undefined>;
  deps?: Partial<CreateApiAppDeps>;
} = {}) {
  const config = makeConfig(overrides.config);
  const pgClient = new ApiTestPgClient();
  const db = drizzle({ client: pgClient as never, schema }) as unknown as Database;
  const storage = new InMemoryStorage();
  const eventBus = new InMemoryEventBus();
  const { queues, enqueued } = createFakeQueues();
  const authStore = new InMemoryAuthStore();
  const authCache = new InMemoryAuthCache();
  const gateway = new MockModelGateway();
  const mcpSessionStore = new InMemoryMcpSessionStore();

  // Seed default workspace row in PG for services that query `workspaces` directly.
  pgClient.seed('workspaces', {
    id: config.DEV_WORKSPACE_ID,
    slug: 'dev-workspace',
    name: 'Local Dev Workspace',
    owner_user_id: config.DEV_USER_ID,
    active_project_id: null,
    default_models: {},
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  const welcomeCalls: string[] = [];
  let welcomeThrowNotFound = false;
  const fakeWelcomeBootstrap = {
    async ensureWelcomeProject(auth: AuthContext) {
      welcomeCalls.push(auth.workspaceId);
      if (welcomeThrowNotFound) {
        throw new CloudError('NOT_FOUND', 'Welcome template not synced', { status: 404, applied: false });
      }
      return { created: false, projectId: '00000000-0000-4000-8000-000000000099' };
    },
  } as unknown as WelcomeBootstrapService;

  const { app, services } = createApiApp({
    config,
    db,
    storage,
    queues,
    eventBus,
    authStore,
    authCache,
    gateway,
    mcpSessionStore,
    welcomeBootstrap: fakeWelcomeBootstrap,
    logger: SILENT_LOGGER,
    runtimeRoot: REPO_ROOT,
    ...overrides.deps,
  });

  return {
    app,
    services,
    db,
    queues,
    gateway,
    config,
    pgClient,
    storage,
    eventBus,
    enqueued,
    authStore,
    authCache,
    welcomeCalls,
    setWelcomeThrowNotFound(value: boolean) {
      welcomeThrowNotFound = value;
    },
  };
}
