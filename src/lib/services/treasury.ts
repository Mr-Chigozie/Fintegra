/**
 * Treasury and cash management: bank accounts, statement import,
 * reconciliation against the ledger, cash position and forecasting.
 */
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { toDecimalString, toMinor, type Minor } from "../accounting/money";
import { autoMatch, csvRecords, weeklyForecast, type ForecastFlow } from "../finance/calc";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { isoDate, parseDate, postSourceJournal, type Actor } from "./ledger";

const TX = { timeout: 20_000 };

export async function createBankAccount(actor: Actor, input: { name: string; bankName?: string; accountNumber?: string; accountId: string }) {
  if (!input.name.trim()) throw new UserError("Enter a name for the bank account.");
  const acct = await db.account.findFirst({ where: { id: input.accountId, tenantId: actor.tenantId, subtype: "CASH_AND_BANK", isPostable: true } });
  if (!acct) throw new UserError("Link the bank account to a postable 'Cash and cash equivalents' ledger account.");
  const b = await db.bankAccount.create({
    data: { tenantId: actor.tenantId, name: input.name.trim(), bankName: input.bankName?.trim() || null, accountNumber: input.accountNumber?.trim() || null, accountId: acct.id },
  });
  await auditTenant({ ...actor, action: "bank_account.create", entityType: "BankAccount", entityId: b.id, details: { name: b.name, ledger: acct.code } });
  return b;
}

/**
 * Import statement lines from CSV. Accepted columns: date, description,
 * reference, and either amount (signed, + = money in) or money_in / money_out.
 */
export async function importStatement(actor: Actor, bankAccountId: string, csv: string): Promise<number> {
  const bank = await db.bankAccount.findFirst({ where: { id: bankAccountId, tenantId: actor.tenantId } });
  if (!bank) throw new UserError("Bank account not found.");
  const recs = csvRecords(csv);
  if (!recs.length) throw new UserError("Paste a CSV with a header row: date, description, reference, amount (or money_in, money_out).");
  const batch = randomUUID();
  const rows = recs.map((r, i) => {
    const line = i + 2;
    let date: Date;
    try { date = parseDate(r.date); } catch { throw new UserError(`Row ${line}: date must be YYYY-MM-DD.`); }
    let amount: Minor;
    try {
      amount = r.amount !== undefined && r.amount !== "" ? toMinor(r.amount) : toMinor(r.money_in || "0") - toMinor(r.money_out || "0");
    } catch { throw new UserError(`Row ${line}: invalid amount.`); }
    if (amount === 0n) throw new UserError(`Row ${line}: amount is zero.`);
    return { tenantId: actor.tenantId, bankAccountId: bank.id, date, description: r.description || "-", reference: r.reference || null, amount: toDecimalString(amount), importBatch: batch };
  });
  await db.bankStatementLine.createMany({ data: rows });
  await auditTenant({ ...actor, action: "bank_statement.import", entityType: "BankAccount", entityId: bank.id, details: { rows: rows.length, batch } });
  return rows.length;
}

/** Posted ledger lines on the bank's ledger account not yet matched to a statement line. */
async function unmatchedLedgerLines(tenantId: string, accountId: string) {
  const lines = await db.journalLine.findMany({
    where: { tenantId, accountId, statementMatch: null, journalEntry: { tenantId, status: "POSTED" } },
    include: { journalEntry: true }, orderBy: { journalEntry: { date: "asc" } },
  });
  return lines.map((l) => ({ ...l, signed: toMinor(l.debit) - toMinor(l.credit) }));
}

export async function autoReconcile(actor: Actor, bankAccountId: string): Promise<number> {
  const bank = await db.bankAccount.findFirst({ where: { id: bankAccountId, tenantId: actor.tenantId } });
  if (!bank) throw new UserError("Bank account not found.");
  const [stmt, ledger] = await Promise.all([
    db.bankStatementLine.findMany({ where: { tenantId: actor.tenantId, bankAccountId, matchedJournalLineId: null } }),
    unmatchedLedgerLines(actor.tenantId, bank.accountId),
  ]);
  const pairs = autoMatch(
    stmt.map((s) => ({ id: s.id, date: s.date, amount: toMinor(s.amount) })),
    ledger.map((l) => ({ id: l.id, date: l.journalEntry.date, amount: l.signed })),
  );
  await db.$transaction(pairs.map(([sid, lid]) => db.bankStatementLine.update({ where: { id: sid }, data: { matchedJournalLineId: lid } })));
  if (pairs.length) await auditTenant({ ...actor, action: "bank_reconcile.auto", entityType: "BankAccount", entityId: bankAccountId, details: { matched: pairs.length } });
  return pairs.length;
}

export async function matchManually(actor: Actor, statementLineId: string, journalLineId: string) {
  const s = await db.bankStatementLine.findFirst({ where: { id: statementLineId, tenantId: actor.tenantId }, include: { bankAccount: true } });
  if (!s) throw new UserError("Statement line not found.");
  const l = await db.journalLine.findFirst({ where: { id: journalLineId, tenantId: actor.tenantId, accountId: s.bankAccount.accountId, journalEntry: { status: "POSTED" } }, include: { statementMatch: true } });
  if (!l) throw new UserError("Select a posted ledger line on this bank account.");
  if (l.statementMatch) throw new UserError("That ledger line is already matched.");
  if (toMinor(l.debit) - toMinor(l.credit) !== toMinor(s.amount)) throw new UserError("Amounts differ. Only equal amounts can be matched.");
  await db.bankStatementLine.update({ where: { id: s.id }, data: { matchedJournalLineId: l.id } });
  await auditTenant({ ...actor, action: "bank_reconcile.match", entityType: "BankStatementLine", entityId: s.id, details: { journalLineId } });
}

export async function unmatch(actor: Actor, statementLineId: string) {
  const s = await db.bankStatementLine.findFirst({ where: { id: statementLineId, tenantId: actor.tenantId } });
  if (!s) throw new UserError("Statement line not found.");
  await db.bankStatementLine.update({ where: { id: s.id }, data: { matchedJournalLineId: null } });
  await auditTenant({ ...actor, action: "bank_reconcile.unmatch", entityType: "BankStatementLine", entityId: s.id });
}

/** Post a statement-only item (bank charges, interest) and match it in one step. */
export async function postStatementLine(actor: Actor, statementLineId: string, contraAccountId: string) {
  await db.$transaction(async (tx) => {
    const s = await tx.bankStatementLine.findFirst({ where: { id: statementLineId, tenantId: actor.tenantId, matchedJournalLineId: null }, include: { bankAccount: true } });
    if (!s) throw new UserError("Unmatched statement line not found.");
    const amt = toMinor(s.amount);
    const abs = amt < 0n ? -amt : amt;
    const bankSide = amt > 0n ? { debit: abs, credit: 0n } : { debit: 0n, credit: abs };
    const j = await postSourceJournal(tx, actor, {
      date: s.date, description: `Bank statement: ${s.description}`, source: "BANKING", reference: s.reference ?? undefined, externalRef: `stmt:${s.id}`,
      lines: [
        { accountId: s.bankAccount.accountId, ...bankSide, description: s.description },
        { accountId: contraAccountId, debit: bankSide.credit, credit: bankSide.debit, description: s.description },
      ],
    });
    const bankLine = await tx.journalLine.findFirstOrThrow({ where: { journalEntryId: j.id, accountId: s.bankAccount.accountId } });
    await tx.bankStatementLine.update({ where: { id: s.id }, data: { matchedJournalLineId: bankLine.id } });
  }, TX);
}

export async function reconciliation(tenantId: string, bankAccountId: string) {
  const bank = await db.bankAccount.findFirst({ where: { id: bankAccountId, tenantId }, include: { account: true } });
  if (!bank) return null;
  const [stmt, ledgerOpen, ledgerAgg] = await Promise.all([
    db.bankStatementLine.findMany({ where: { tenantId, bankAccountId }, orderBy: [{ date: "asc" }, { createdAt: "asc" }], include: { matchedLine: { include: { journalEntry: true } } } }),
    unmatchedLedgerLines(tenantId, bank.accountId),
    db.journalLine.aggregate({ where: { tenantId, accountId: bank.accountId, journalEntry: { tenantId, status: "POSTED" } }, _sum: { debit: true, credit: true } }),
  ]);
  const statementBalance = stmt.reduce((t, s) => t + toMinor(s.amount), 0n);
  const ledgerBalance = toMinor(ledgerAgg._sum.debit ?? "0") - toMinor(ledgerAgg._sum.credit ?? "0");
  const unmatchedStatement = stmt.filter((s) => !s.matchedJournalLineId);
  const unmatchedStatementTotal = unmatchedStatement.reduce((t, s) => t + toMinor(s.amount), 0n);
  const unmatchedLedgerTotal = ledgerOpen.reduce((t, l) => t + l.signed, 0n);
  return {
    bank, stmt, unmatchedStatement, ledgerOpen, statementBalance, ledgerBalance, unmatchedStatementTotal, unmatchedLedgerTotal,
    /** Statement + ledger-only items − statement-only items should equal the ledger */
    difference: statementBalance + unmatchedLedgerTotal - unmatchedStatementTotal - ledgerBalance,
  };
}

/** Current cash position per cash/bank ledger account, from posted entries. */
export async function cashPosition(tenantId: string) {
  const accounts = await db.account.findMany({ where: { tenantId, subtype: "CASH_AND_BANK" }, orderBy: { code: "asc" } });
  const sums = await db.journalLine.groupBy({
    by: ["accountId"], where: { tenantId, accountId: { in: accounts.map((a) => a.id) }, journalEntry: { tenantId, status: "POSTED" } },
    _sum: { debit: true, credit: true },
  });
  const bal = new Map(sums.map((s) => [s.accountId, toMinor(s._sum.debit ?? "0") - toMinor(s._sum.credit ?? "0")]));
  const rows = accounts.map((a) => ({ account: a, balance: bal.get(a.id) ?? 0n })).filter((r) => r.account.isActive || r.balance !== 0n);
  return { rows, total: rows.reduce((t, r) => t + r.balance, 0n) };
}

/** 13-week forecast: open receivables by due date in, open payables and planned items out. */
export async function cashForecast(tenantId: string, weeks = 13) {
  const today = parseDate(isoDate(new Date()));
  const [pos, docs, items, payroll] = await Promise.all([
    cashPosition(tenantId),
    db.partyDocument.findMany({ where: { tenantId, status: { in: ["POSTED", "PENDING_APPROVAL"] } } }),
    db.cashForecastItem.findMany({ where: { tenantId, date: { gte: new Date(today.getTime() - 90 * 86_400_000) } }, orderBy: { date: "asc" } }),
    db.payRun.findMany({ where: { tenantId, status: { in: ["POSTED", "PENDING_APPROVAL", "DRAFT"] }, paymentJournalId: null } }),
  ]);
  const flows: (ForecastFlow & { label: string })[] = [];
  for (const d of docs) {
    const out = toMinor(d.total) - toMinor(d.amountPaid);
    if (out <= 0n) continue;
    flows.push({ date: d.dueDate, amount: d.kind === "INVOICE" ? out : -out, label: `${d.number}` });
  }
  for (const i of items) flows.push({ date: i.date, amount: toMinor(i.amount), label: i.description });
  for (const p of payroll) flows.push({ date: p.payDate, amount: -toMinor(p.net), label: `Net pay ${p.period}` });
  return { opening: pos.total, weeks: weeklyForecast(pos.total, flows, today, weeks), items, flows };
}
