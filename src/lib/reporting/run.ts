/**
 * Runs designer layouts against the ledger. Statement layouts get their
 * series (actual, prior year, budget; per department when a column asks)
 * from posted journal lines and approved budgets.
 */
import "server-only";
import { db } from "../db";
import { toMinor, type Minor } from "../accounting/money";
import type { LedgerAccount, NetBalances } from "../accounting/types";
import { loadAccounts } from "../services/ledger";
import { coverage, evaluateStatement, statementTable, type BaseMeasure, type StatementDefinition } from "./layout";
import type { ReportTable } from "./table";

const DAY = 86_400_000;
export const shiftYear = (d: Date, years: number) => {
  const x = new Date(d);
  x.setUTCFullYear(x.getUTCFullYear() + years);
  // 29 Feb → 28 Feb
  if (x.getUTCDate() !== d.getUTCDate()) x.setUTCDate(0);
  return x;
};
const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

/** Net (Dr − Cr) per account from posted lines, optionally for one department. */
export async function netByAccount(tenantId: string, opts: { from?: Date; to: Date; excludeClosing?: boolean; departmentId?: string | null }): Promise<NetBalances> {
  const rows = await db.journalLine.groupBy({
    by: ["accountId"],
    where: {
      tenantId,
      ...(opts.departmentId ? { departmentId: opts.departmentId } : {}),
      journalEntry: { tenantId, status: "POSTED", date: { gte: opts.from, lte: opts.to }, ...(opts.excludeClosing ? { source: { not: "CLOSING" } } : {}) },
    },
    _sum: { debit: true, credit: true },
  });
  return new Map(rows.map((r) => [r.accountId, toMinor(r._sum.debit ?? "0") - toMinor(r._sum.credit ?? "0")]));
}

/** Months of a financial year that overlap [from, to]. */
export function overlappingMonths(fyStart: Date, fyEnd: Date, from: Date, to: Date): number {
  let n = 0;
  const d = new Date(Date.UTC(fyStart.getUTCFullYear(), fyStart.getUTCMonth(), 1));
  while (d <= fyEnd) {
    const monthEnd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    if (monthEnd >= from && d <= to) n++;
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return n;
}

/** Approved budgets phased evenly by month over [from, to], as net debit (income budgets negative). */
export async function budgetByAccount(tenantId: string, from: Date, to: Date, departmentId?: string | null): Promise<NetBalances> {
  const fys = await db.fiscalYear.findMany({ where: { tenantId, startDate: { lte: to }, endDate: { gte: from } } });
  const out: NetBalances = new Map();
  for (const fy of fys) {
    const budget = await db.budget.findFirst({ where: { tenantId, fiscalYearId: fy.id, status: "POSTED" }, include: { lines: { include: { account: true } } } });
    if (!budget) continue;
    const total = overlappingMonths(fy.startDate, fy.endDate, fy.startDate, fy.endDate);
    const months = overlappingMonths(fy.startDate, fy.endDate, from, to);
    if (!months || !total) continue;
    for (const l of budget.lines) {
      if (departmentId && l.departmentId !== departmentId) continue;
      const credit = l.account.type === "INCOME" || l.account.type === "LIABILITY" || l.account.type === "EQUITY";
      const phased = (toMinor(l.amount) * BigInt(months)) / BigInt(total);
      out.set(l.accountId, (out.get(l.accountId) ?? 0n) + (credit ? -phased : phased));
    }
  }
  return out;
}

export interface StatementRun { table: ReportTable; missing: LedgerAccount[]; doubled: LedgerAccount[] }

/** Loader for one series: measure + optional department code. */
export type SeriesLoader = (m: BaseMeasure, departmentCode?: string) => Promise<NetBalances | null>;

export async function evaluateWith(def: StatementDefinition, accounts: LedgerAccount[], loader: SeriesLoader, title: string, subtitle: string[]): Promise<StatementRun> {
  // Prefetch every series the columns need, then evaluate synchronously
  const want = new Map<string, [BaseMeasure, string | undefined]>();
  for (const c of def.columns) {
    const bases: BaseMeasure[] = c.measure === "ACTUAL" ? ["ACTUAL"] : c.measure === "PRIOR" ? ["PRIOR"] : c.measure === "BUDGET" ? ["BUDGET"]
      : c.measure.endsWith("BUDGET") ? ["ACTUAL", "BUDGET"] : ["ACTUAL", "PRIOR"];
    for (const b of bases) want.set(`${b}|${c.department ?? ""}`, [b, c.department]);
  }
  want.set("ACTUAL|", ["ACTUAL", undefined]);
  const got = new Map<string, NetBalances | null>();
  await Promise.all([...want].map(async ([k, [m, d]]) => got.set(k, await loader(m, d))));
  const evaluated = evaluateStatement(def, accounts, (m, d) => got.get(`${m}|${d ?? ""}`) ?? null);
  const cov = coverage(def, accounts, got.get("ACTUAL|") ?? new Map());
  return { table: statementTable(def, evaluated, title, subtitle), ...cov };
}

export async function runStatementLayout(
  tenant: { id: string; baseCurrency: string }, def: StatementDefinition, range: { from: Date; to: Date }, title: string, departmentCode?: string,
): Promise<StatementRun> {
  const [accounts, depts] = await Promise.all([loadAccounts(tenant.id), db.department.findMany({ where: { tenantId: tenant.id } })]);
  const deptId = (code?: string) => {
    const c = code || departmentCode;
    if (!c) return null;
    const d = depts.find((x) => x.code === c.toUpperCase());
    if (!d) throw new Error(`Unknown department code ${c}.`);
    return d.id;
  };
  const { from, to } = range;
  const loader: SeriesLoader = async (m, dept) => {
    const departmentId = deptId(dept);
    if (def.basis === "BALANCE") {
      if (m === "BUDGET") return null;
      return netByAccount(tenant.id, { to: m === "PRIOR" ? shiftYear(to, -1) : to, departmentId });
    }
    if (m === "BUDGET") return budgetByAccount(tenant.id, from, to, departmentId);
    if (m === "PRIOR") return netByAccount(tenant.id, { from: shiftYear(from, -1), to: shiftYear(to, -1), excludeClosing: true, departmentId });
    return netByAccount(tenant.id, { from, to, excludeClosing: true, departmentId });
  };
  const subtitle = [
    def.basis === "BALANCE" ? `As at ${fmt(to)}` : `For the period ${fmt(from)} to ${fmt(to)}`,
    `Amounts in ${tenant.baseCurrency}${departmentCode ? ` · Department ${departmentCode.toUpperCase()}` : ""}`,
  ];
  return evaluateWith(def, accounts, loader, title, subtitle);
}

export const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY);
export type { Minor };
