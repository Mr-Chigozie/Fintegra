import type { JournalSource } from "@prisma/client";
import { db, type Tx } from "../db";
import { toDecimalString, toMinor, type Minor } from "../accounting/money";
import { buildReversalLines, validateJournalLines } from "../accounting/journal";
import type { EntryLine, LedgerAccount, NetBalances } from "../accounting/types";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { notifyDecision, notifyJournalApprovers, resolveRequests } from "./notifications";
import { emitEvent } from "./webhooks";

export interface Actor { tenantId: string; userId: string; userName: string }

export const USER_SOURCES: JournalSource[] = [
  "MANUAL", "OPENING_BALANCE", "ADJUSTMENT", "ACCRUAL", "PREPAYMENT", "DEPRECIATION", "PROVISION",
];

/**
 * Sources whose approval happens before the journal exists: reversals and
 * closing entries, and subledger documents that went through the approval
 * matrix (invoices, bills, settlements, pay runs). Integration postings are
 * NOT exempt: they wait for journal approval when the company requires it.
 */
export const APPROVAL_EXEMPT: JournalSource[] = ["REVERSAL", "CLOSING", "RECEIVABLES", "PAYABLES", "BANKING", "PAYROLL", "TAX", "TREASURY"];

export interface JournalLineInput {
  accountId: string;
  description?: string;
  debit: string;
  credit: string;
  branchId?: string;
  departmentId?: string;
  costCentreId?: string;
}

export interface JournalInput {
  date: string;
  reference?: string;
  description: string;
  source: JournalSource;
  lines: JournalLineInput[];
  /** Idempotency key for imported journals (unique per company) */
  externalRef?: string;
}

// ─────────────────────────── helpers ───────────────────────────

export function parseDate(s: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new UserError("Enter a valid date (YYYY-MM-DD).");
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new UserError("Enter a valid date.");
  return d;
}

export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** Atomic, gap-free per-tenant counter. */
export async function nextSequence(tx: Tx, tenantId: string, key: string): Promise<number> {
  const rows = await tx.$queryRaw<{ n: number }[]>`
    INSERT INTO "DocumentSequence" ("tenantId", "key", "next") VALUES (${tenantId}, ${key}, 2)
    ON CONFLICT ("tenantId", "key") DO UPDATE SET "next" = "DocumentSequence"."next" + 1
    RETURNING ("next" - 1)::int AS n`;
  return Number(rows[0].n);
}

async function findPeriod(tx: Tx, tenantId: string, date: Date) {
  const period = await tx.accountingPeriod.findFirst({
    where: { tenantId, startDate: { lte: date }, endDate: { gte: date } },
  });
  if (!period) throw new UserError(`There is no accounting period for ${isoDate(date)}. Create the fiscal year under Periods first.`);
  return period;
}

function assertPeriodOpen(period: { name: string; status: string }) {
  if (period.status !== "OPEN") throw new UserError(`Period ${period.name} is ${period.status.toLowerCase()}. Postings are not allowed.`);
}

type PreparedLine = EntryLine & Omit<JournalLineInput, "debit" | "credit">;

/** Parse amounts, drop blank rows and check every reference belongs to this tenant. */
async function prepareLines(tx: Tx, tenantId: string, raw: JournalLineInput[]): Promise<PreparedLine[]> {
  const lines: PreparedLine[] = [];
  for (const [i, l] of raw.entries()) {
    const blank = !l.accountId && !Number(l.debit || 0) && !Number(l.credit || 0);
    if (blank) continue;
    let debit: Minor, credit: Minor;
    try {
      debit = toMinor(l.debit || "0");
      credit = toMinor(l.credit || "0");
    } catch (e) {
      throw new UserError(`Line ${i + 1}: ${(e as Error).message}`);
    }
    lines.push({
      accountId: l.accountId, debit, credit,
      description: l.description?.trim() || undefined,
      branchId: l.branchId || undefined, departmentId: l.departmentId || undefined, costCentreId: l.costCentreId || undefined,
    });
  }

  const accountIds = [...new Set(lines.map((l) => l.accountId).filter(Boolean))];
  const accounts = await tx.account.findMany({ where: { tenantId, id: { in: accountIds } } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  lines.forEach((l, i) => {
    const a = byId.get(l.accountId);
    if (!a) throw new UserError(`Line ${i + 1}: select a valid account.`);
    if (!a.isActive) throw new UserError(`Line ${i + 1}: account ${a.code} is inactive.`);
    if (!a.isPostable) throw new UserError(`Line ${i + 1}: ${a.code} is a header account and cannot receive postings.`);
  });

  const checkDim = async (ids: (string | undefined)[], find: (ids: string[]) => Promise<{ id: string }[]>, label: string) => {
    const want = [...new Set(ids.filter(Boolean) as string[])];
    if (!want.length) return;
    const found = await find(want);
    if (found.length !== want.length) throw new UserError(`Invalid ${label} selected.`);
  };
  await checkDim(lines.map((l) => l.branchId), (ids) => tx.branch.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true } }), "branch");
  await checkDim(lines.map((l) => l.departmentId), (ids) => tx.department.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true } }), "department");
  await checkDim(lines.map((l) => l.costCentreId), (ids) => tx.costCentre.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true } }), "cost centre");
  return lines;
}

function lineRows(tenantId: string, journalEntryId: string, lines: PreparedLine[]) {
  return lines.map((l, i) => ({
    tenantId, journalEntryId, lineNo: i + 1, accountId: l.accountId,
    description: l.description ?? null,
    debit: toDecimalString(l.debit), credit: toDecimalString(l.credit),
    branchId: l.branchId ?? null, departmentId: l.departmentId ?? null, costCentreId: l.costCentreId ?? null,
  }));
}

function assertValid(lines: EntryLine[]) {
  const v = validateJournalLines(lines);
  if (!v.ok) throw new UserError(v.errors.join(" "));
  return v;
}

// READ COMMITTED plus explicit row locks (FOR UPDATE on the journal, the
// sequence row lock in nextSequence) serialises competing postings without
// serialization-failure retries.
const TX_OPTS = { timeout: 20_000 };

// ─────────────────────────── drafts ───────────────────────────

/** Create or update a draft. Drafts may be unbalanced; balance is enforced at submit/post. */
export async function saveDraft(actor: Actor, input: JournalInput, id?: string): Promise<string> {
  if (!USER_SOURCES.includes(input.source)) throw new UserError("Invalid journal type.");
  if (!input.description.trim()) throw new UserError("Enter a narration/description.");
  const date = parseDate(input.date);

  return db.$transaction(async (tx) => {
    const period = await findPeriod(tx, actor.tenantId, date);
    assertPeriodOpen(period);
    const lines = await prepareLines(tx, actor.tenantId, input.lines);
    if (lines.length === 0) throw new UserError("Add at least one line.");
    for (const [i, l] of lines.entries()) {
      if (l.debit < 0n || l.credit < 0n) throw new UserError(`Line ${i + 1}: amounts cannot be negative.`);
      if (l.debit > 0n && l.credit > 0n) throw new UserError(`Line ${i + 1}: a line cannot carry both a debit and a credit.`);
    }
    const totalDebit = toDecimalString(lines.reduce((t, l) => t + l.debit, 0n));
    const totalCredit = toDecimalString(lines.reduce((t, l) => t + l.credit, 0n));
    const header = {
      date, periodId: period.id, reference: input.reference?.trim() || null,
      description: input.description.trim(), source: input.source, totalDebit, totalCredit,
    };

    let journalId: string;
    if (id) {
      const existing = await tx.journalEntry.findFirst({ where: { id, tenantId: actor.tenantId } });
      if (!existing) throw new UserError("Journal not found.");
      if (existing.status === "POSTED") throw new UserError("Posted journals cannot be edited. Reverse it instead.");
      await tx.journalLine.deleteMany({ where: { journalEntryId: id, tenantId: actor.tenantId } });
      await tx.journalEntry.update({ where: { id }, data: { ...header, status: "DRAFT", submittedById: null } });
      journalId = id;
    } else {
      const n = await nextSequence(tx, actor.tenantId, "draft");
      const created = await tx.journalEntry.create({
        data: { ...header, tenantId: actor.tenantId, number: `DRAFT-${n}`, createdById: actor.userId, externalRef: input.externalRef ?? null },
      });
      journalId = created.id;
    }
    await tx.journalLine.createMany({ data: lineRows(actor.tenantId, journalId, lines) });
    await auditTenant({
      tenantId: actor.tenantId, userId: actor.userId, userName: actor.userName,
      action: id ? "journal.draft.update" : "journal.draft.create", entityType: "JournalEntry", entityId: journalId,
      details: { date: input.date, description: header.description, totalDebit, totalCredit },
    }, tx);
    return journalId;
  }, TX_OPTS);
}

export async function deleteDraft(actor: Actor, id: string) {
  await db.$transaction(async (tx) => {
    const j = await tx.journalEntry.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!j) throw new UserError("Journal not found.");
    if (j.status === "POSTED") throw new UserError("Posted journals cannot be deleted. Reverse it instead.");
    await tx.journalEntry.delete({ where: { id } });
    await auditTenant({
      tenantId: actor.tenantId, userId: actor.userId, userName: actor.userName,
      action: "journal.draft.delete", entityType: "JournalEntry", entityId: id,
      details: { number: j.number, description: j.description, totalDebit: j.totalDebit.toString() },
    }, tx);
  }, TX_OPTS);
}

async function lockJournal(tx: Tx, tenantId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM "JournalEntry" WHERE id = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
  const j = await tx.journalEntry.findFirst({
    where: { id, tenantId },
    include: { lines: { orderBy: { lineNo: "asc" } }, period: true, tenant: true },
  });
  if (!j) throw new UserError("Journal not found.");
  return j;
}

const toEntryLines = (lines: { accountId: string; debit: { toString(): string }; credit: { toString(): string } }[]): EntryLine[] =>
  lines.map((l) => ({ accountId: l.accountId, debit: toMinor(l.debit), credit: toMinor(l.credit) }));

// ─────────────────────────── workflow ───────────────────────────

export async function submitForApproval(actor: Actor, id: string) {
  await db.$transaction(async (tx) => {
    const j = await lockJournal(tx, actor.tenantId, id);
    if (j.status !== "DRAFT") throw new UserError("Only drafts can be submitted.");
    assertPeriodOpen(j.period);
    assertValid(toEntryLines(j.lines));
    await tx.journalEntry.update({ where: { id }, data: { status: "PENDING_APPROVAL", submittedById: actor.userId } });
    await auditTenant({ tenantId: actor.tenantId, userId: actor.userId, userName: actor.userName, action: "journal.submit", entityType: "JournalEntry", entityId: id }, tx);
    await notifyJournalApprovers(tx, actor.tenantId, id);
  }, TX_OPTS);
}

export async function rejectJournal(actor: Actor, id: string, reason: string) {
  await db.$transaction(async (tx) => {
    const j = await lockJournal(tx, actor.tenantId, id);
    if (j.status !== "PENDING_APPROVAL") throw new UserError("Only journals awaiting approval can be rejected.");
    await resolveRequests(tx, actor.tenantId, "JOURNAL", id);
    await notifyDecision(tx, actor.tenantId, "JOURNAL", id, "REJECTED", actor, reason, [j.createdById, j.submittedById].filter((x): x is string => !!x));
    await tx.journalEntry.update({ where: { id }, data: { status: "DRAFT", submittedById: null } });
    await auditTenant({ tenantId: actor.tenantId, userId: actor.userId, userName: actor.userName, action: "journal.reject", entityType: "JournalEntry", entityId: id, details: { reason } }, tx);
  }, TX_OPTS);
}

/** Validate and post inside an open transaction; assigns the permanent gap-free number. */
async function postInTx(tx: Tx, actor: Actor, id: string, opts: { approve?: boolean } = {}) {
  const j = await lockJournal(tx, actor.tenantId, id);
  if (j.status === "POSTED") throw new UserError("Journal is already posted.");
  if (j.tenant.requireApproval && !opts.approve && !APPROVAL_EXEMPT.includes(j.source)) {
    throw new UserError("Your company requires approval: submit the journal for approval instead.");
  }
  if (opts.approve) {
    if (j.status !== "PENDING_APPROVAL") throw new UserError("Only journals awaiting approval can be approved.");
    if (j.createdById === actor.userId || j.submittedById === actor.userId) {
      throw new UserError("Segregation of duties: you cannot approve a journal you prepared or submitted.");
    }
  }
  assertPeriodOpen(j.period);
  const v = assertValid(toEntryLines(j.lines));

  // Re-check accounts at posting time (could have been deactivated since drafting)
  const accounts = await tx.account.findMany({ where: { tenantId: actor.tenantId, id: { in: j.lines.map((l) => l.accountId) } } });
  for (const a of accounts) {
    if (!a.isActive || !a.isPostable) throw new UserError(`Account ${a.code} can no longer receive postings.`);
  }

  const seq = await nextSequence(tx, actor.tenantId, "journal");
  const number = `${j.tenant.journalPrefix}-${String(seq).padStart(6, "0")}`;
  await tx.journalEntry.update({
    where: { id },
    data: {
      status: "POSTED", number, postedById: actor.userId, postedAt: new Date(),
      approvedById: opts.approve ? actor.userId : null,
      totalDebit: toDecimalString(v.totalDebit), totalCredit: toDecimalString(v.totalCredit),
    },
  });
  await auditTenant({
    tenantId: actor.tenantId, userId: actor.userId, userName: actor.userName,
    action: opts.approve ? "journal.approve_post" : "journal.post", entityType: "JournalEntry", entityId: id,
    details: { number, draftNumber: j.number, total: toDecimalString(v.totalDebit), date: isoDate(j.date) },
  }, tx);
  if (opts.approve) {
    await resolveRequests(tx, actor.tenantId, "JOURNAL", id);
    await notifyDecision(tx, actor.tenantId, "JOURNAL", id, "APPROVED", actor);
  }
  await emitEvent(tx, actor.tenantId, "journal.posted", {
    journalId: id, number, date: isoDate(j.date), source: j.source, reference: j.reference, externalRef: j.externalRef, description: j.description, total: toDecimalString(v.totalDebit),
  });
  return number;
}

export async function postJournal(actor: Actor, id: string, opts: { approve?: boolean } = {}) {
  return db.$transaction((tx) => postInTx(tx, actor, id, opts), TX_OPTS);
}

/** Corrections are made by an equal and opposite entry, never by editing. */
export async function reverseJournal(actor: Actor, id: string, dateStr: string, reason: string): Promise<string> {
  return db.$transaction((tx) => reverseJournalTx(tx, actor, id, dateStr, reason), TX_OPTS);
}

/** Subledger journals are reversed from their source document so the subledger stays in step. */
const SUBLEDGER_SOURCES: JournalSource[] = ["RECEIVABLES", "PAYABLES", "PAYROLL"];

export async function reverseJournalTx(tx: Tx, actor: Actor, id: string, dateStr: string, reason: string, opts: { fromSource?: boolean } = {}): Promise<string> {
  if (!reason.trim()) throw new UserError("Give a reason for the reversal.");
  const date = parseDate(dateStr);
  {
    const orig = await lockJournal(tx, actor.tenantId, id);
    if (!opts.fromSource && SUBLEDGER_SOURCES.includes(orig.source)) {
      throw new UserError("This entry belongs to a revenue, expenditure or payroll document. Cancel it from that document instead.");
    }
    if (orig.status !== "POSTED") throw new UserError("Only posted journals can be reversed.");
    if (orig.source === "CLOSING") throw new UserError("Year-end closing entries cannot be reversed here.");
    if (orig.reversalOfId) throw new UserError("This entry is itself a reversal and cannot be reversed again.");
    const already = await tx.journalEntry.findFirst({ where: { reversalOfId: id, tenantId: actor.tenantId } });
    if (already) throw new UserError(`Already reversed by ${already.number}.`);
    if (date < orig.date) throw new UserError("The reversal date cannot be earlier than the original entry.");

    const period = await findPeriod(tx, actor.tenantId, date);
    assertPeriodOpen(period);
    const lines = buildReversalLines(toEntryLines(orig.lines));
    const n = await nextSequence(tx, actor.tenantId, "draft");
    const rev = await tx.journalEntry.create({
      data: {
        tenantId: actor.tenantId, number: `DRAFT-${n}`, date, periodId: period.id,
        reference: orig.number, description: `Reversal of ${orig.number}: ${reason.trim()}`,
        source: "REVERSAL", reversalOfId: orig.id, createdById: actor.userId,
      },
    });
    await tx.journalLine.createMany({
      data: lineRows(actor.tenantId, rev.id, lines.map((l, i) => ({
        ...l,
        description: orig.lines[i].description ?? undefined,
        branchId: orig.lines[i].branchId ?? undefined,
        departmentId: orig.lines[i].departmentId ?? undefined,
        costCentreId: orig.lines[i].costCentreId ?? undefined,
      }))),
    });
    await postInTx(tx, actor, rev.id);
    await auditTenant({
      tenantId: actor.tenantId, userId: actor.userId, userName: actor.userName,
      action: "journal.reverse", entityType: "JournalEntry", entityId: orig.id, details: { reversalId: rev.id, reason },
    }, tx);
    return rev.id;
  }
}

/** System postings (closing entries). Created and posted atomically. */
export async function postSystemJournal(
  tx: Tx, actor: Actor,
  input: { date: Date; description: string; source: JournalSource; reference?: string; lines: EntryLine[] },
): Promise<string> {
  const period = await findPeriod(tx, actor.tenantId, input.date);
  const n = await nextSequence(tx, actor.tenantId, "draft");
  const j = await tx.journalEntry.create({
    data: {
      tenantId: actor.tenantId, number: `DRAFT-${n}`, date: input.date, periodId: period.id,
      reference: input.reference ?? null, description: input.description, source: input.source, createdById: actor.userId,
    },
  });
  await tx.journalLine.createMany({ data: lineRows(actor.tenantId, j.id, input.lines.map((l) => ({ ...l, description: l.description ?? undefined }))) });
  await postInTx(tx, actor, j.id);
  return j.id;
}

/**
 * The posting boundary for every module (revenue, expenditure, treasury,
 * payroll, integrations). Lines are validated like manual journals, dimension
 * ids are checked against the tenant, and externalRef makes posting idempotent:
 * a second call with the same reference returns the existing journal.
 *
 * mode "post" posts immediately (approval-exempt sources, or no approval
 * required); mode "submit" leaves the journal awaiting approval.
 */
export async function postSourceJournal(
  tx: Tx, actor: Actor,
  input: {
    date: Date; description: string; source: JournalSource; reference?: string; externalRef?: string;
    lines: (EntryLine & { departmentId?: string | null; branchId?: string | null; costCentreId?: string | null })[];
  },
  mode: "post" | "submit" = "post",
): Promise<{ id: string; number: string; status: "POSTED" | "PENDING_APPROVAL"; replay: boolean }> {
  if (input.externalRef) {
    const existing = await tx.journalEntry.findFirst({ where: { tenantId: actor.tenantId, externalRef: input.externalRef } });
    if (existing) return { id: existing.id, number: existing.number, status: existing.status === "POSTED" ? "POSTED" : "PENDING_APPROVAL", replay: true };
  }
  const period = await findPeriod(tx, actor.tenantId, input.date);
  assertPeriodOpen(period);
  const lines = await prepareLines(tx, actor.tenantId, input.lines.map((l) => ({
    accountId: l.accountId, description: l.description ?? undefined,
    debit: toDecimalString(l.debit), credit: toDecimalString(l.credit),
    departmentId: l.departmentId ?? undefined, branchId: l.branchId ?? undefined, costCentreId: l.costCentreId ?? undefined,
  })));
  const v = assertValid(lines);
  const n = await nextSequence(tx, actor.tenantId, "draft");
  const j = await tx.journalEntry.create({
    data: {
      tenantId: actor.tenantId, number: `DRAFT-${n}`, date: input.date, periodId: period.id,
      reference: input.reference ?? null, externalRef: input.externalRef ?? null,
      description: input.description, source: input.source, createdById: actor.userId,
      totalDebit: toDecimalString(v.totalDebit), totalCredit: toDecimalString(v.totalCredit),
      ...(mode === "submit" ? { status: "PENDING_APPROVAL" as const, submittedById: actor.userId } : {}),
    },
  });
  await tx.journalLine.createMany({ data: lineRows(actor.tenantId, j.id, lines) });
  if (mode === "submit") {
    await auditTenant({ ...actor, action: "journal.submit", entityType: "JournalEntry", entityId: j.id, details: { source: input.source, externalRef: input.externalRef } }, tx);
    return { id: j.id, number: j.number, status: "PENDING_APPROVAL", replay: false };
  }
  const number = await postInTx(tx, actor, j.id);
  return { id: j.id, number, status: "POSTED", replay: false };
}

// ─────────────────────────── balances ───────────────────────────

export async function loadAccounts(tenantId: string): Promise<(LedgerAccount & { isActive: boolean; isPostable: boolean })[]> {
  return db.account.findMany({
    where: { tenantId },
    orderBy: { code: "asc" },
    select: { id: true, code: true, name: true, type: true, subtype: true, isActive: true, isPostable: true },
  });
}

/**
 * Net balances (debits − credits) from POSTED journal lines only.
 * @param excludeClosing exclude year-end closing entries (for period P&L, cash flow and equity movements)
 */
export async function netBalances(
  tenantId: string,
  opts: { from?: Date; to?: Date; excludeClosing?: boolean; client?: Tx | typeof db } = {},
): Promise<NetBalances> {
  const client = opts.client ?? db;
  const rows = await client.journalLine.groupBy({
    by: ["accountId"],
    where: {
      tenantId,
      journalEntry: {
        tenantId, status: "POSTED",
        date: { gte: opts.from, lte: opts.to },
        ...(opts.excludeClosing ? { source: { not: "CLOSING" } } : {}),
      },
    },
    _sum: { debit: true, credit: true },
  });
  const out: NetBalances = new Map();
  for (const r of rows) out.set(r.accountId, toMinor(r._sum.debit ?? "0") - toMinor(r._sum.credit ?? "0"));
  return out;
}

export function dayBefore(d: Date) {
  return new Date(d.getTime() - 86_400_000);
}
