import { db, type Tx } from "../db";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { buildClosingLines } from "../accounting/journal";
import { RETAINED_EARNINGS_CODE } from "../accounting/default-coa";
import { isoDate, netBalances, postSystemJournal, type Actor } from "./ledger";
import { loadAccounts } from "./ledger";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Start date (UTC) of the financial year containing `date`. */
export function fiscalYearStart(date: Date, fyStartMonth: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + 1;
  return new Date(Date.UTC(m >= fyStartMonth ? y : y - 1, fyStartMonth - 1, 1));
}

/** Twelve monthly periods for a financial year starting at `start`. */
export function buildYear(start: Date) {
  const periods = Array.from({ length: 12 }, (_, i) => {
    const s = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
    const e = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i + 1, 0));
    return { name: `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`, startDate: s, endDate: e };
  });
  const end = periods[11].endDate;
  const name = start.getUTCMonth() === 0
    ? `FY${start.getUTCFullYear()}`
    : `FY${start.getUTCFullYear()}/${String(end.getUTCFullYear()).slice(2)}`;
  return { name, startDate: start, endDate: end, periods };
}

export async function createFiscalYearTx(tx: Tx, tenantId: string, start: Date) {
  const y = buildYear(start);
  const overlap = await tx.fiscalYear.findFirst({
    where: { tenantId, startDate: { lte: y.endDate }, endDate: { gte: y.startDate } },
  });
  if (overlap) throw new UserError(`${overlap.name} already covers part of that year.`);
  return tx.fiscalYear.create({
    data: {
      tenantId, name: y.name, startDate: y.startDate, endDate: y.endDate,
      periods: { create: y.periods.map((p) => ({ ...p, tenantId })) },
    },
  });
}

/** Create the next fiscal year after the latest one (or the current one if none). */
export async function createNextFiscalYear(actor: Actor) {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { id: actor.tenantId } });
  const latest = await db.fiscalYear.findFirst({ where: { tenantId: actor.tenantId }, orderBy: { startDate: "desc" } });
  const start = latest
    ? new Date(Date.UTC(latest.endDate.getUTCFullYear(), latest.endDate.getUTCMonth() + 1, 1))
    : fiscalYearStart(new Date(), tenant.fyStartMonth);
  const fy = await db.$transaction((tx) => createFiscalYearTx(tx, actor.tenantId, start));
  await auditTenant({ ...actorAudit(actor), action: "period.year.create", entityType: "FiscalYear", entityId: fy.id, details: { name: fy.name } });
  return fy;
}

/** Create the fiscal year BEFORE the earliest one (for opening balances / back-dated history). */
export async function createPriorFiscalYear(actor: Actor) {
  const earliest = await db.fiscalYear.findFirst({ where: { tenantId: actor.tenantId }, orderBy: { startDate: "asc" } });
  if (!earliest) return createNextFiscalYear(actor);
  const start = new Date(Date.UTC(earliest.startDate.getUTCFullYear() - 1, earliest.startDate.getUTCMonth(), 1));
  const fy = await db.$transaction((tx) => createFiscalYearTx(tx, actor.tenantId, start));
  await auditTenant({ ...actorAudit(actor), action: "period.year.create", entityType: "FiscalYear", entityId: fy.id, details: { name: fy.name } });
  return fy;
}

const actorAudit = (a: Actor) => ({ tenantId: a.tenantId, userId: a.userId, userName: a.userName });

export async function setPeriodStatus(actor: Actor, periodId: string, status: "OPEN" | "LOCKED") {
  const p = await db.accountingPeriod.findFirst({ where: { id: periodId, tenantId: actor.tenantId } });
  if (!p) throw new UserError("Period not found.");
  if (p.status === "CLOSED") throw new UserError("Closed periods cannot be reopened.");
  if (p.status === status) return;
  await db.accountingPeriod.update({ where: { id: p.id }, data: { status } });
  await auditTenant({ ...actorAudit(actor), action: status === "LOCKED" ? "period.lock" : "period.unlock", entityType: "AccountingPeriod", entityId: p.id, details: { name: p.name } });
}

/**
 * Year-end close: post the closing entry (income & expense → retained
 * earnings), then permanently close every period in the year.
 */
export async function closeFiscalYear(actor: Actor, fiscalYearId: string) {
  const fy = await db.fiscalYear.findFirst({ where: { id: fiscalYearId, tenantId: actor.tenantId }, include: { periods: { orderBy: { startDate: "asc" } } } });
  if (!fy) throw new UserError("Fiscal year not found.");
  if (fy.status === "CLOSED") throw new UserError(`${fy.name} is already closed.`);

  const earlierOpen = await db.fiscalYear.findFirst({ where: { tenantId: actor.tenantId, status: { not: "CLOSED" }, startDate: { lt: fy.startDate } } });
  if (earlierOpen) throw new UserError(`Close ${earlierOpen.name} first.`);

  const unposted = await db.journalEntry.count({
    where: { tenantId: actor.tenantId, status: { not: "POSTED" }, date: { gte: fy.startDate, lte: fy.endDate } },
  });
  if (unposted) throw new UserError(`${unposted} draft or pending journal(s) are dated in ${fy.name}. Post or delete them first.`);

  const re = await db.account.findFirst({ where: { tenantId: actor.tenantId, subtype: "RETAINED_EARNINGS", isActive: true }, orderBy: { code: "asc" } });
  if (!re) throw new UserError(`A retained earnings account (e.g. ${RETAINED_EARNINGS_CODE}) is required to close the year.`);

  const accounts = await loadAccounts(actor.tenantId);
  const lastPeriod = fy.periods[fy.periods.length - 1];

  await db.$transaction(async (tx) => {
    const balances = await netBalances(actor.tenantId, { to: fy.endDate, client: tx });
    const lines = buildClosingLines(accounts, balances, re.id);
    // The closing entry is posted into the final period even if it was locked
    await tx.accountingPeriod.update({ where: { id: lastPeriod.id }, data: { status: "OPEN" } });
    let closingEntryId: string | null = null;
    if (lines.length) {
      closingEntryId = await postSystemJournal(tx, actor, {
        date: fy.endDate, source: "CLOSING", reference: fy.name,
        description: `Year-end closing entry ${fy.name}: transfer of profit or loss to retained earnings`, lines,
      });
    }
    await tx.accountingPeriod.updateMany({ where: { fiscalYearId: fy.id, tenantId: actor.tenantId }, data: { status: "CLOSED" } });
    await tx.fiscalYear.update({ where: { id: fy.id }, data: { status: "CLOSED", closingEntryId } });
    // Make sure the next year exists so posting can continue
    const next = await tx.fiscalYear.findFirst({ where: { tenantId: actor.tenantId, startDate: { gt: fy.endDate } } });
    if (!next) {
      await createFiscalYearTx(tx, actor.tenantId, new Date(Date.UTC(fy.endDate.getUTCFullYear(), fy.endDate.getUTCMonth() + 1, 1)));
    }
    await auditTenant({ ...actorAudit(actor), action: "period.year.close", entityType: "FiscalYear", entityId: fy.id, details: { name: fy.name, closingEntryId, endDate: isoDate(fy.endDate) } }, tx);
  }, { timeout: 30_000 });
}
