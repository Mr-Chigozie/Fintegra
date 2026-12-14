import "server-only";
import { db } from "./db";
import { toMinor, type Minor } from "./accounting/money";
import { dayBefore, isoDate, loadAccounts, netBalances, parseDate } from "./services/ledger";
import { fiscalYearStart } from "./services/periods";
import {
  cashFlowStatement, changesInEquity, financialPosition, financialRatios, incomeStatement, trialBalance,
} from "./accounting/statements";

export interface Range { from: Date; to: Date; fromStr: string; toStr: string }

/** Report range from ?from=&to=, defaulting to the current financial year to date. */
export function reportRange(params: Record<string, string | string[] | undefined>, fyStartMonth: number): Range {
  const get = (k: string) => { const v = params[k]; return Array.isArray(v) ? v[0] : v; };
  const today = new Date(`${isoDate(new Date())}T00:00:00Z`);
  let to = today, from = fiscalYearStart(today, fyStartMonth);
  try { if (get("to")) to = parseDate(get("to")!); } catch { /* keep default */ }
  try { if (get("from")) from = parseDate(get("from")!); } catch { /* keep default */ }
  if (from > to) from = fiscalYearStart(to, fyStartMonth);
  return { from, to, fromStr: isoDate(from), toStr: isoDate(to) };
}

/** Everything is computed from POSTED ledger lines; nothing is stored separately. */
export async function buildReports(tenantId: string, range: Range) {
  const [accounts, closing, opening, movement] = await Promise.all([
    loadAccounts(tenantId),
    netBalances(tenantId, { to: range.to }),
    netBalances(tenantId, { to: dayBefore(range.from) }),
    netBalances(tenantId, { from: range.from, to: range.to, excludeClosing: true }),
  ]);
  const is = incomeStatement(accounts, movement);
  const fp = financialPosition(accounts, closing);
  return {
    accounts,
    trialBalance: trialBalance(accounts, closing),
    incomeStatement: is,
    financialPosition: fp,
    cashFlow: cashFlowStatement(accounts, opening, movement),
    changesInEquity: changesInEquity(accounts, opening, movement),
    ratios: financialRatios(fp, is),
  };
}

export async function pendingApprovals(tenantId: string) {
  return db.journalEntry.count({ where: { tenantId, status: "PENDING_APPROVAL" } });
}

/** Income and expenditure by department for a range (posted entries, closing entries excluded). */
export async function departmentalReport(tenantId: string, range: Range) {
  const [rows, departments, accounts] = await Promise.all([
    db.journalLine.groupBy({
      by: ["departmentId", "accountId"],
      where: { tenantId, account: { type: { in: ["INCOME", "EXPENSE"] } }, journalEntry: { tenantId, status: "POSTED", source: { not: "CLOSING" }, date: { gte: range.from, lte: range.to } } },
      _sum: { debit: true, credit: true },
    }),
    db.department.findMany({ where: { tenantId }, orderBy: { code: "asc" } }),
    db.account.findMany({ where: { tenantId, type: { in: ["INCOME", "EXPENSE"] } } }),
  ]);
  const type = new Map(accounts.map((a) => [a.id, a]));
  const out = new Map<string, { income: Minor; expense: Minor; byAccount: Map<string, Minor> }>();
  for (const r of rows) {
    const k = r.departmentId ?? "";
    const a = type.get(r.accountId)!;
    const net = toMinor(r._sum.debit ?? "0") - toMinor(r._sum.credit ?? "0");
    const cur = out.get(k) ?? { income: 0n, expense: 0n, byAccount: new Map() };
    if (a.type === "INCOME") cur.income += -net; else cur.expense += net;
    cur.byAccount.set(a.id, (cur.byAccount.get(a.id) ?? 0n) + (a.type === "INCOME" ? -net : net));
    out.set(k, cur);
  }
  const list = [...departments.map((d) => ({ id: d.id, code: d.code, name: d.name })), { id: "", code: "—", name: "Not assigned to a department" }]
    .map((d) => ({ ...d, ...(out.get(d.id) ?? { income: 0n, expense: 0n, byAccount: new Map<string, Minor>() }) }))
    .filter((d) => d.income !== 0n || d.expense !== 0n);
  return { rows: list, accounts: type, totalIncome: list.reduce((t, d) => t + d.income, 0n), totalExpense: list.reduce((t, d) => t + d.expense, 0n) };
}
