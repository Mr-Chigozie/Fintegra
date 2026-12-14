/**
 * Format engine for financial statements (pure; no database access).
 *
 * An administrator defines a statement as ordered rows and columns:
 *   rows    heading | accounts (an account selection) | formula (over row ids) | blank
 *   columns a measure (actual, prior year, budget, variances, %) optionally
 *           restricted to one department
 *
 * Account selection syntax (comma or space separated, any combination):
 *   4000          one account code
 *   4000-4999     a code range (numeric when both ends are numeric)
 *   41*           a code prefix
 *   type:INCOME   an account type      subtype:REVENUE   an IFRS classification
 *   all           every account
 *   !4150 / !subtype:X   exclude (applied after the includes)
 *
 * Values are computed from net balances (debit − credit); `sign: -1` presents
 * credit balances (income, liabilities, equity) as positive figures.
 */
import { type Minor } from "../accounting/money";
import type { AccountSubtype, AccountType, LedgerAccount, NetBalances } from "../accounting/types";
import { SUBTYPES_BY_TYPE } from "../accounting/types";
import type { Cell, Column, ReportTable, Row } from "./table";

export const MEASURES = {
  ACTUAL: "Actual",
  PRIOR: "Prior year (same period)",
  BUDGET: "Budget (phased to the period)",
  VAR_BUDGET: "Variance: actual − budget",
  VAR_PRIOR: "Change: actual − prior year",
  PCT_BUDGET: "% of budget used",
  PCT_PRIOR: "% change on prior year",
} as const;
export type Measure = keyof typeof MEASURES;
export type BaseMeasure = "ACTUAL" | "PRIOR" | "BUDGET";

export interface LayoutColumn { label: string; measure: Measure; department?: string }
export type RowType = "heading" | "accounts" | "formula" | "blank";
export type RowLook = "normal" | "bold" | "total" | "grand";
export interface LayoutRow {
  id?: string;
  type: RowType;
  label: string;
  select?: string;
  sign?: 1 | -1;
  /** Show one line per account under the row */
  detail?: boolean;
  formula?: string;
  style?: RowLook;
  hideIfZero?: boolean;
  indent?: number;
}
export interface StatementDefinition {
  /** PERIOD: movements over the range (P&L, I&E). BALANCE: cumulative balances at the end date (financial position). */
  basis: "PERIOD" | "BALANCE";
  columns: LayoutColumn[];
  rows: LayoutRow[];
  notes?: string;
}

// ─────────────────────────── selection ───────────────────────────

type Matcher =
  | { k: "all" } | { k: "code"; v: string } | { k: "range"; from: string; to: string } | { k: "prefix"; v: string }
  | { k: "type"; v: AccountType } | { k: "subtype"; v: AccountSubtype };
export interface Selection { include: Matcher[]; exclude: Matcher[] }

const TYPES: AccountType[] = ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"];
const SUBTYPES = Object.values(SUBTYPES_BY_TYPE).flat();

export function parseSelection(src: string): Selection {
  const sel: Selection = { include: [], exclude: [] };
  for (const raw of src.split(/[\s,;]+/).filter(Boolean)) {
    const neg = raw.startsWith("!");
    const tok = neg ? raw.slice(1) : raw;
    let m: Matcher;
    const lower = tok.toLowerCase();
    if (lower === "all") m = { k: "all" };
    else if (lower.startsWith("type:")) {
      const v = tok.slice(5).toUpperCase() as AccountType;
      if (!TYPES.includes(v)) throw new Error(`Unknown account type "${tok.slice(5)}". Use ${TYPES.join(", ")}.`);
      m = { k: "type", v };
    } else if (lower.startsWith("subtype:")) {
      const v = tok.slice(8).toUpperCase() as AccountSubtype;
      if (!SUBTYPES.includes(v)) throw new Error(`Unknown classification "${tok.slice(8)}".`);
      m = { k: "subtype", v };
    } else if (/^[A-Za-z0-9.]+-[A-Za-z0-9.]+$/.test(tok)) {
      const [from, to] = tok.split("-");
      m = { k: "range", from, to };
    } else if (/^[A-Za-z0-9.]+\*$/.test(tok)) m = { k: "prefix", v: tok.slice(0, -1) };
    else if (/^[A-Za-z0-9.]+$/.test(tok)) m = { k: "code", v: tok };
    else throw new Error(`Cannot read "${raw}" in the account selection.`);
    (neg ? sel.exclude : sel.include).push(m);
  }
  return sel;
}

function inRange(code: string, from: string, to: string) {
  const num = /^\d+$/;
  if (num.test(code) && num.test(from) && num.test(to)) {
    const c = Number(code);
    return c >= Number(from) && c <= Number(to);
  }
  return code >= from && code <= to;
}

function hit(m: Matcher, a: LedgerAccount): boolean {
  switch (m.k) {
    case "all": return true;
    case "code": return a.code === m.v;
    case "range": return inRange(a.code, m.from, m.to);
    case "prefix": return a.code.startsWith(m.v);
    case "type": return a.type === m.v;
    case "subtype": return a.subtype === m.v;
  }
}

export function matches(sel: Selection, a: LedgerAccount): boolean {
  return sel.include.some((m) => hit(m, a)) && !sel.exclude.some((m) => hit(m, a));
}

// ─────────────────────────── formulas ───────────────────────────

type Tok = { t: "id"; v: string } | { t: "num"; v: number } | { t: "op"; v: "+" | "-" | "*" | "/" | "(" | ")" };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:([A-Za-z_][A-Za-z0-9_]*)|(\d+(?:\.\d+)?)|([+\-*/()]))/y;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new Error(`Cannot read the formula near "${src.slice(pos, pos + 10)}".`);
    if (m[1]) out.push({ t: "id", v: m[1] });
    else if (m[2]) out.push({ t: "num", v: Number(m[2]) });
    else out.push({ t: "op", v: m[3] as "+" });
    pos = re.lastIndex;
  }
  return out;
}

/** Formula AST: + − between row ids; * and / only by a constant (e.g. "tax * 0.3", "total / 12"). */
type Node = { n: "id"; v: string } | { n: "num"; v: number } | { n: "neg"; a: Node } | { n: "bin"; op: "+" | "-" | "*" | "/"; a: Node; b: Node };

export function parseFormula(src: string): Node {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const expr = (): Node => {
    let a = term();
    while (peek()?.t === "op" && (peek()!.v === "+" || peek()!.v === "-")) { const op = (toks[i++] as { v: "+" | "-" }).v; a = { n: "bin", op, a, b: term() }; }
    return a;
  };
  const term = (): Node => {
    let a = unary();
    while (peek()?.t === "op" && (peek()!.v === "*" || peek()!.v === "/")) {
      const op = (toks[i++] as { v: "*" | "/" }).v;
      const b = unary();
      if (b.n !== "num" && !(op === "*" && a.n === "num")) throw new Error("Multiply or divide only by a number, e.g. tax * 0.3.");
      a = { n: "bin", op, a, b };
    }
    return a;
  };
  const unary = (): Node => {
    const t = toks[i++];
    if (!t) throw new Error("The formula ends unexpectedly.");
    if (t.t === "op" && t.v === "-") return { n: "neg", a: unary() };
    if (t.t === "op" && t.v === "(") { const e = expr(); const c = toks[i++]; if (!c || c.t !== "op" || c.v !== ")") throw new Error("Missing closing bracket."); return e; }
    if (t.t === "id") return { n: "id", v: t.v };
    if (t.t === "num") return { n: "num", v: t.v };
    throw new Error(`Unexpected "${t.v}" in the formula.`);
  };
  const tree = expr();
  if (i < toks.length) throw new Error("Unexpected text at the end of the formula.");
  return tree;
}

export function formulaRefs(node: Node, out = new Set<string>()): Set<string> {
  if (node.n === "id") out.add(node.v);
  else if (node.n === "neg") formulaRefs(node.a, out);
  else if (node.n === "bin") { formulaRefs(node.a, out); formulaRefs(node.b, out); }
  return out;
}

const SCALE = 1_000_000;
function scaleBy(x: Minor, factor: number, divide: boolean): Minor {
  const f = BigInt(Math.round(factor * SCALE));
  if (f === 0n) { if (divide) throw new Error("Division by zero in a formula."); return 0n; }
  const num = divide ? x * BigInt(SCALE) : x * f;
  const den = divide ? f : BigInt(SCALE);
  // round half away from zero
  const q = num / den, r = num % den;
  return 2n * (r < 0n ? -r : r) >= (den < 0n ? -den : den) ? q + (num < 0n === den < 0n ? 1n : -1n) : q;
}

export function evalFormula(node: Node, get: (id: string) => Minor): Minor {
  switch (node.n) {
    case "id": return get(node.v);
    case "num": throw new Error("A formula cannot be just a number.");
    case "neg": return -evalFormula(node.a, get);
    case "bin": {
      if (node.op === "*") return node.a.n === "num" ? scaleBy(evalFormula(node.b, get), node.a.v, false) : scaleBy(evalFormula(node.a, get), (node.b as { v: number }).v, false);
      if (node.op === "/") return scaleBy(evalFormula(node.a, get), (node.b as { v: number }).v, true);
      const a = evalFormula(node.a, get), b = evalFormula(node.b, get);
      return node.op === "+" ? a + b : a - b;
    }
  }
}

// ─────────────────────────── validation ───────────────────────────

export function validateDefinition(def: StatementDefinition): string[] {
  const errors: string[] = [];
  if (!def.columns.length) errors.push("Add at least one column.");
  if (def.basis === "BALANCE" && def.columns.some((c) => c.measure.includes("BUDGET"))) errors.push("Budget columns apply to period statements only (budgets are for income and expenditure).");
  const ids = new Set<string>();
  def.rows.forEach((r, i) => {
    const where = `Row ${i + 1}${r.label ? ` (${r.label})` : ""}`;
    if (r.id) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(r.id)) errors.push(`${where}: the row id must start with a letter and use letters, digits or _.`);
      if (ids.has(r.id)) errors.push(`${where}: row id "${r.id}" is used twice.`);
    }
    if (r.type === "accounts") {
      if (!r.select?.trim()) errors.push(`${where}: enter an account selection.`);
      else try { const s = parseSelection(r.select); if (!s.include.length) errors.push(`${where}: the selection has no accounts to include.`); } catch (e) { errors.push(`${where}: ${(e as Error).message}`); }
    }
    if (r.type === "formula") {
      if (!r.formula?.trim()) errors.push(`${where}: enter a formula, e.g. revenue - cost_of_sales.`);
      else try {
        for (const ref of formulaRefs(parseFormula(r.formula))) if (!ids.has(ref)) errors.push(`${where}: "${ref}" must be the id of a row above this one.`);
      } catch (e) { errors.push(`${where}: ${(e as Error).message}`); }
    }
    if (r.id) ids.add(r.id);
  });
  return errors;
}

/**
 * Completeness: accounts with a balance that no accounts row picks up (for a
 * PERIOD layout only income and expense accounts are expected), and accounts
 * picked up by more than one row (double counting unless intended).
 */
export function coverage(def: StatementDefinition, accounts: LedgerAccount[], actual: NetBalances) {
  const sels = def.rows.filter((r) => r.type === "accounts" && r.select).map((r) => { try { return parseSelection(r.select!); } catch { return null; } }).filter(Boolean) as Selection[];
  const inScope = (a: LedgerAccount) => def.basis === "BALANCE" || a.type === "INCOME" || a.type === "EXPENSE";
  const missing: LedgerAccount[] = [], doubled: LedgerAccount[] = [];
  for (const a of accounts) {
    const n = sels.filter((s) => matches(s, a)).length;
    if (n === 0 && inScope(a) && (actual.get(a.id) ?? 0n) !== 0n) missing.push(a);
    if (n > 1) doubled.push(a);
  }
  return { missing, doubled };
}

// ─────────────────────────── evaluation ───────────────────────────

/** Supplies net balances for a base measure, optionally for one department; null = not available. */
export type SeriesSource = (measure: BaseMeasure, department?: string) => NetBalances | null;

const seriesKey = (m: BaseMeasure, dept?: string) => `${m}|${dept ?? ""}`;
function basesFor(c: LayoutColumn): BaseMeasure[] {
  switch (c.measure) {
    case "ACTUAL": return ["ACTUAL"];
    case "PRIOR": return ["PRIOR"];
    case "BUDGET": return ["BUDGET"];
    case "VAR_BUDGET": case "PCT_BUDGET": return ["ACTUAL", "BUDGET"];
    case "VAR_PRIOR": case "PCT_PRIOR": return ["ACTUAL", "PRIOR"];
  }
}

export interface EvaluatedRow { row: LayoutRow; values: Cell[]; details: { account: LedgerAccount; values: Cell[] }[] }

export function evaluateStatement(def: StatementDefinition, accounts: LedgerAccount[], source: SeriesSource): EvaluatedRow[] {
  const errs = validateDefinition(def);
  if (errs.length) throw new Error(errs.join(" "));
  // Which series are needed
  const keys = new Map<string, { m: BaseMeasure; d?: string }>();
  for (const c of def.columns) for (const m of basesFor(c)) keys.set(seriesKey(m, c.department), { m, d: c.department });
  const series = new Map<string, NetBalances | null>();
  for (const [k, { m, d }] of keys) series.set(k, source(m, d));
  const sorted = [...accounts].sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

  // Per row and series: the presented amount
  const byId = new Map<string, Map<string, Minor | null>>();
  const rowSeries: Map<string, Minor | null>[] = [];
  const rowAccounts: LedgerAccount[][] = [];
  def.rows.forEach((r, idx) => {
    const vals = new Map<string, Minor | null>();
    let accts: LedgerAccount[] = [];
    if (r.type === "accounts") {
      const sel = parseSelection(r.select!);
      accts = sorted.filter((a) => matches(sel, a));
      const sign = BigInt(r.sign ?? 1);
      for (const [k, s] of series) vals.set(k, s ? accts.reduce((t, a) => t + (s.get(a.id) ?? 0n), 0n) * sign : null);
    } else if (r.type === "formula") {
      const tree = parseFormula(r.formula!);
      for (const k of series.keys()) {
        let missing = false;
        const v = evalFormula(tree, (id) => { const x = byId.get(id)?.get(k); if (x === null || x === undefined) { missing = true; return 0n; } return x; });
        vals.set(k, missing ? null : v);
      }
    }
    rowSeries[idx] = vals;
    rowAccounts[idx] = accts;
    if (r.id) byId.set(r.id, vals);
  });

  const columnValue = (c: LayoutColumn, get: (m: BaseMeasure) => Minor | null): Cell => {
    const A = get("ACTUAL"), P = get("PRIOR"), B = get("BUDGET");
    switch (c.measure) {
      case "ACTUAL": return A;
      case "PRIOR": return P;
      case "BUDGET": return B;
      case "VAR_BUDGET": return A === null || B === null ? null : A - B;
      case "VAR_PRIOR": return A === null || P === null ? null : A - P;
      case "PCT_BUDGET": return A === null || B === null || B === 0n ? null : Number((A * 100000n) / B) / 100000;
      case "PCT_PRIOR": return A === null || P === null || P === 0n ? null : Number(((A - P) * 100000n) / (P < 0n ? -P : P)) / 100000;
    }
  };

  return def.rows.map((r, idx) => {
    if (r.type === "heading" || r.type === "blank") return { row: r, values: def.columns.map(() => null), details: [] };
    const vals = rowSeries[idx];
    const values = def.columns.map((c) => columnValue(c, (m) => vals.get(seriesKey(m, c.department)) ?? null));
    const details = r.type === "accounts" && r.detail
      ? rowAccounts[idx].map((a) => {
          const sign = BigInt(r.sign ?? 1);
          const v = def.columns.map((c) => columnValue(c, (m) => { const s = series.get(seriesKey(m, c.department)); return s ? (s.get(a.id) ?? 0n) * sign : null; }));
          return { account: a, values: v };
        }).filter((d) => d.values.some((v) => v !== null && v !== 0n && v !== 0))
      : [];
    return { row: r, values, details };
  });
}

const isZero = (v: Cell) => v === null || v === 0n || v === 0;

export function statementTable(def: StatementDefinition, evaluated: EvaluatedRow[], title: string, subtitle: string[]): ReportTable {
  const columns: Column[] = [{ label: "", kind: "text", width: 3 }, ...def.columns.map((c) => ({ label: c.label, kind: c.measure.startsWith("PCT") ? "pct" as const : "money" as const }))];
  const rows: Row[] = [];
  for (const e of evaluated) {
    const r = e.row;
    if (r.type === "blank") { rows.push({ cells: [], style: "blank" }); continue; }
    if (r.type === "heading") { rows.push({ cells: [r.label], style: "heading", indent: r.indent }); continue; }
    if (r.hideIfZero && e.values.every(isZero) && e.details.length === 0) continue;
    const style = r.style === "grand" ? "grand" : r.style === "total" ? "total" : r.style === "bold" ? "subtotal" : "normal";
    rows.push({ cells: [r.label, ...e.values], style, indent: r.indent });
    for (const d of e.details) rows.push({ cells: [`${d.account.code} ${d.account.name}`, ...d.values], style: "detail", indent: (r.indent ?? 0) + 1 });
  }
  return { title, subtitle, columns, rows, notes: def.notes ? [def.notes] : undefined, landscape: def.columns.length > 4 };
}
