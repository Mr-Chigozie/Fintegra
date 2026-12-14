import { db, type Tx } from "../db";
import { toMinor, type Minor } from "../accounting/money";
import { checkBudget, type BudgetCheckLine, type BudgetControlMode } from "../finance/calc";
import { UserError } from "../errors";

type Client = Tx | typeof db;

/** The approved budget covering a date, if any (one approved budget per fiscal year). */
export async function approvedBudgetFor(client: Client, tenantId: string, date: Date) {
  const fy = await client.fiscalYear.findFirst({ where: { tenantId, startDate: { lte: date }, endDate: { gte: date } } });
  if (!fy) return null;
  const budget = await client.budget.findFirst({ where: { tenantId, fiscalYearId: fy.id, status: "POSTED" }, include: { lines: true } });
  return budget ? { budget, fy } : null;
}

/** Posted spend per (account, department) in a range; key "acct|dept" plus "acct|*" for the whole account. */
export async function actualsByKey(client: Client, tenantId: string, from: Date, to: Date, accountIds: string[]): Promise<Map<string, Minor>> {
  const rows = await client.journalLine.groupBy({
    by: ["accountId", "departmentId"],
    where: { tenantId, accountId: { in: accountIds }, journalEntry: { tenantId, status: "POSTED", date: { gte: from, lte: to }, source: { not: "CLOSING" } } },
    _sum: { debit: true, credit: true },
  });
  const out = new Map<string, Minor>();
  const add = (k: string, v: Minor) => out.set(k, (out.get(k) ?? 0n) + v);
  for (const r of rows) {
    const net = toMinor(r._sum.debit ?? "0") - toMinor(r._sum.credit ?? "0");
    add(`${r.accountId}|${r.departmentId ?? ""}`, net);
    add(`${r.accountId}|*`, net);
  }
  return out;
}

/** Commitments: supplier bills submitted for approval but not yet posted. */
export async function commitmentsByKey(client: Client, tenantId: string, from: Date, to: Date, excludeDocumentId?: string): Promise<Map<string, Minor>> {
  const lines = await client.partyDocumentLine.findMany({
    where: { tenantId, document: { tenantId, kind: "BILL", status: "PENDING_APPROVAL", date: { gte: from, lte: to }, ...(excludeDocumentId ? { id: { not: excludeDocumentId } } : {}) } },
  });
  const out = new Map<string, Minor>();
  const add = (k: string, v: Minor) => out.set(k, (out.get(k) ?? 0n) + v);
  for (const l of lines) {
    add(`${l.accountId}|${l.departmentId ?? ""}`, toMinor(l.amount));
    add(`${l.accountId}|*`, toMinor(l.amount));
  }
  return out;
}

/**
 * Budget control for proposed expenditure. A budget line for the exact
 * department is used when present, otherwise an organisation-wide line for the account.
 * Returns warnings; throws when the budget's control mode is BLOCK.
 */
export async function enforceBudget(client: Client, tenantId: string, date: Date, lines: { accountId: string; departmentId?: string | null; amount: Minor }[], excludeDocumentId?: string): Promise<string[]> {
  const found = await approvedBudgetFor(client, tenantId, date);
  if (!found || found.budget.control === "NONE") return [];
  const { budget, fy } = found;
  const accounts = await client.account.findMany({ where: { tenantId, id: { in: lines.map((l) => l.accountId) } } });
  const expenseIds = new Set(accounts.filter((a) => a.type === "EXPENSE" || a.type === "ASSET").map((a) => a.id));
  const relevant = lines.filter((l) => expenseIds.has(l.accountId));
  if (!relevant.length) return [];
  const [actual, committed] = await Promise.all([
    actualsByKey(client, tenantId, fy.startDate, fy.endDate, relevant.map((l) => l.accountId)),
    commitmentsByKey(client, tenantId, fy.startDate, fy.endDate, excludeDocumentId),
  ]);
  const name = new Map(accounts.map((a) => [a.id, `${a.code} ${a.name}`]));
  const check: BudgetCheckLine[] = relevant.map((l) => {
    const exact = budget.lines.find((b) => b.accountId === l.accountId && (b.departmentId ?? "") === (l.departmentId ?? ""));
    const wide = budget.lines.find((b) => b.accountId === l.accountId && !b.departmentId);
    const bl = exact ?? wide;
    const key = bl ? (bl.departmentId ? `${l.accountId}|${bl.departmentId}` : `${l.accountId}|*`) : `${l.accountId}|${l.departmentId ?? ""}`;
    return { key, label: name.get(l.accountId) ?? l.accountId, amount: l.amount, budget: bl ? toMinor(bl.amount) : null, actual: actual.get(key) ?? 0n, committed: committed.get(key) ?? 0n };
  });
  const res = checkBudget(budget.control as BudgetControlMode, check);
  if (res.blocked) throw new UserError(`Budget control (${budget.name}): ${res.messages.join(" ")}`);
  return res.messages;
}

/** Budget vs actual for a budget, with commitments and the evenly phased budget to date. */
export async function budgetVsActual(tenantId: string, budgetId: string, asAt: Date) {
  const budget = await db.budget.findFirst({
    where: { id: budgetId, tenantId },
    include: { lines: { include: { account: true, department: true } } },
  });
  if (!budget) return null;
  const fy = await db.fiscalYear.findFirstOrThrow({ where: { id: budget.fiscalYearId, tenantId } });
  const to = asAt < fy.endDate ? asAt : fy.endDate;
  const accountIds = [...new Set(budget.lines.map((l) => l.accountId))];
  const [actual, committed] = await Promise.all([
    actualsByKey(db, tenantId, fy.startDate, to, accountIds),
    commitmentsByKey(db, tenantId, fy.startDate, fy.endDate),
  ]);
  const monthsElapsed = to < fy.startDate ? 0
    : (to.getUTCFullYear() - fy.startDate.getUTCFullYear()) * 12 + (to.getUTCMonth() - fy.startDate.getUTCMonth()) + 1;
  const rows = budget.lines.map((l) => {
    const key = `${l.accountId}|${l.departmentId ?? "*"}`;
    const sign = l.account.type === "INCOME" ? -1n : 1n; // show income as positive
    const amt = toMinor(l.amount);
    const act = (actual.get(key) ?? 0n) * sign;
    const com = committed.get(key) ?? 0n;
    return { line: l, budget: amt, toDate: (amt * BigInt(Math.min(12, monthsElapsed))) / 12n, actual: act, committed: com, available: amt - act - com };
  }).sort((a, b) => a.line.account.code.localeCompare(b.line.account.code) || (a.line.department?.code ?? "").localeCompare(b.line.department?.code ?? ""));
  return { budget, fy, rows, monthsElapsed: Math.min(12, Math.max(0, monthsElapsed)) };
}
