/**
 * Treasury registers and foreign exchange:
 *  - investments (fixed deposits, treasury bills) and borrowings (term loans,
 *    overdrafts): placement / drawdown, interest accrual, repayment and maturity
 *  - exchange rates and month-end revaluation of foreign-currency monetary accounts
 * Everything posts through postSourceJournal (source TREASURY).
 */
import type { FacilityKind } from "@prisma/client";
import { db, type Tx } from "../db";
import { toDecimalString, toMinor, type Minor } from "../accounting/money";
import { percentToBp } from "../finance/calc";
import { MATURITY_BUCKETS, daysBetween, maturityBucket, rateToScaled, revaluation, simpleInterest } from "../finance/treasury";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { resolveAccounts } from "../policies";
import { isoDate, parseDate, postSourceJournal, type Actor } from "./ledger";
import { emitEvent } from "./webhooks";

const TX = { timeout: 20_000 };

export interface FacilityInput {
  kind: FacilityKind; reference: string; counterparty: string; instrument: string; principal: string; ratePercent: string; dayBasis: string;
  startDate: string; maturityDate: string; bankAccountId: string; principalAccountId: string; interestAccountId?: string; accruedAccountId: string;
}

export async function createFacility(actor: Actor, input: FacilityInput): Promise<string> {
  const ref = input.reference.trim().toUpperCase();
  if (!ref || !input.counterparty.trim() || !input.instrument.trim()) throw new UserError("Enter a reference, counterparty and instrument.");
  let principal: Minor, rateBp: number;
  try { principal = toMinor(input.principal); rateBp = percentToBp(input.ratePercent); } catch (e) { throw new UserError((e as Error).message); }
  if (principal <= 0n) throw new UserError("Enter the principal.");
  const basis = Number(input.dayBasis || 365);
  if (basis !== 365 && basis !== 360) throw new UserError("Day basis must be 365 or 360.");
  const start = parseDate(input.startDate), maturity = parseDate(input.maturityDate);
  if (maturity <= start) throw new UserError("Maturity must be after the start date.");
  const inv = input.kind === "INVESTMENT";
  return db.$transaction(async (tx) => {
    const bank = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, tenantId: actor.tenantId, active: true } });
    if (!bank) throw new UserError("Select the bank account.");
    const defaultInterest = (await resolveAccounts(tx, actor.tenantId, [inv ? "interestIncome" : "interestExpense"]))[inv ? "interestIncome" : "interestExpense"];
    const ids = [input.principalAccountId, input.interestAccountId || defaultInterest, input.accruedAccountId];
    const accts = await tx.account.findMany({ where: { tenantId: actor.tenantId, id: { in: ids }, isActive: true, isPostable: true } });
    const get = (id: string) => accts.find((a) => a.id === id);
    const p = get(ids[0]), i = get(ids[1]), acc = get(ids[2]);
    if (!p || !i || !acc) throw new UserError("Select active postable accounts for principal, interest and accrued interest.");
    if (inv && (p.type !== "ASSET" || i.type !== "INCOME" || acc.type !== "ASSET")) throw new UserError("An investment needs an asset principal account, an income interest account and an asset accrued-interest account.");
    if (!inv && (p.type !== "LIABILITY" || i.type !== "EXPENSE" || acc.type !== "LIABILITY")) throw new UserError("A borrowing needs a liability principal account, an expense interest account and a liability interest-payable account.");
    const f = await tx.facility.create({
      data: {
        tenantId: actor.tenantId, kind: input.kind, reference: ref, counterparty: input.counterparty.trim(), instrument: input.instrument.trim(),
        principal: toDecimalString(principal), outstanding: toDecimalString(principal), rateBp, dayBasis: basis, startDate: start, maturityDate: maturity,
        bankAccountId: bank.id, principalAccountId: p.id, interestAccountId: i.id, accruedAccountId: acc.id, accruedTo: start, createdById: actor.userId,
      },
    });
    const j = await postSourceJournal(tx, actor, {
      date: start, description: `${inv ? "Placement" : "Drawdown"} ${ref} · ${f.counterparty} (${f.instrument})`, source: "TREASURY", reference: ref, externalRef: `facility-open:${f.id}`,
      lines: inv
        ? [{ accountId: p.id, debit: principal, credit: 0n, description: `${f.instrument} ${ref}` }, { accountId: bank.accountId, debit: 0n, credit: principal, description: `Placement ${ref}` }]
        : [{ accountId: bank.accountId, debit: principal, credit: 0n, description: `Drawdown ${ref}` }, { accountId: p.id, debit: 0n, credit: principal, description: `${f.instrument} ${ref}` }],
    });
    await tx.facilityTransaction.create({ data: { tenantId: actor.tenantId, facilityId: f.id, kind: "OPEN", date: start, principal: toDecimalString(principal), journalId: j.id } });
    await auditTenant({ ...actor, action: "facility.create", entityType: "Facility", entityId: f.id, details: { kind: input.kind, reference: ref, principal: toDecimalString(principal), journal: j.number } }, tx);
    await emitEvent(tx, actor.tenantId, "facility.transaction", { facilityId: f.id, reference: ref, kind: inv ? "PLACEMENT" : "DRAWDOWN", amount: toDecimalString(principal), journalNumber: j.number });
    return f.id;
  }, TX);
}

async function lockFacility(tx: Tx, tenantId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM "Facility" WHERE id = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
  const f = await tx.facility.findFirst({ where: { id, tenantId }, include: { bankAccount: true } });
  if (!f) throw new UserError("Facility not found.");
  return f;
}

async function accrueTx(tx: Tx, actor: Actor, id: string, to: Date): Promise<{ interest: Minor; journal?: string }> {
  const f = await lockFacility(tx, actor.tenantId, id);
  if (f.status !== "ACTIVE") throw new UserError("This facility is closed.");
  const end = to > f.maturityDate ? f.maturityDate : to;
  const days = daysBetween(f.accruedTo ?? f.startDate, end);
  if (days <= 0) return { interest: 0n };
  const interest = simpleInterest(toMinor(f.outstanding), f.rateBp, days, f.dayBasis);
  if (interest <= 0n) { await tx.facility.update({ where: { id }, data: { accruedTo: end } }); return { interest: 0n }; }
  const inv = f.kind === "INVESTMENT";
  const label = `Interest ${f.reference} ${isoDate(f.accruedTo ?? f.startDate)} to ${isoDate(end)} (${days} days)`;
  const j = await postSourceJournal(tx, actor, {
    date: end, description: label, source: "TREASURY", reference: f.reference, externalRef: `facility-accrual:${f.id}:${isoDate(end)}`,
    lines: inv
      ? [{ accountId: f.accruedAccountId, debit: interest, credit: 0n, description: label }, { accountId: f.interestAccountId, debit: 0n, credit: interest, description: label }]
      : [{ accountId: f.interestAccountId, debit: interest, credit: 0n, description: label }, { accountId: f.accruedAccountId, debit: 0n, credit: interest, description: label }],
  });
  await tx.facility.update({ where: { id }, data: { accruedTo: end, accruedInterest: toDecimalString(toMinor(f.accruedInterest) + interest) } });
  await tx.facilityTransaction.create({ data: { tenantId: actor.tenantId, facilityId: id, kind: "ACCRUAL", date: end, interest: toDecimalString(interest), journalId: j.id } });
  return { interest, journal: j.number };
}

export async function accrueInterest(actor: Actor, id: string, dateStr: string): Promise<string> {
  const to = parseDate(dateStr);
  return db.$transaction(async (tx) => {
    const r = await accrueTx(tx, actor, id, to);
    if (!r.journal) throw new UserError("No interest to accrue up to that date.");
    await auditTenant({ ...actor, action: "facility.accrue", entityType: "Facility", entityId: id, details: { to: dateStr, interest: toDecimalString(r.interest), journal: r.journal } }, tx);
    return `Interest of ${toDecimalString(r.interest)} accrued (${r.journal}).`;
  }, TX);
}

/** Accrue all active facilities to a date (month-end routine). */
export async function accrueAll(actor: Actor, dateStr: string): Promise<number> {
  const to = parseDate(dateStr);
  const list = await db.facility.findMany({ where: { tenantId: actor.tenantId, status: "ACTIVE" }, select: { id: true } });
  let n = 0;
  for (const f of list) {
    await db.$transaction(async (tx) => { if ((await accrueTx(tx, actor, f.id, to)).journal) n++; }, TX);
  }
  if (n) await auditTenant({ ...actor, action: "facility.accrue_all", details: { to: dateStr, facilities: n } });
  return n;
}

/** Repay (borrowing) or redeem (investment) principal; all accrued interest is settled at the same time. */
export async function settleFacility(actor: Actor, id: string, input: { date: string; principal: string }): Promise<string> {
  const date = parseDate(input.date);
  let principal: Minor;
  try { principal = toMinor(input.principal || "0"); } catch (e) { throw new UserError((e as Error).message); }
  if (principal < 0n) throw new UserError("Principal cannot be negative.");
  return db.$transaction(async (tx) => {
    await accrueTx(tx, actor, id, date);
    const f = await lockFacility(tx, actor.tenantId, id);
    const outstanding = toMinor(f.outstanding), accrued = toMinor(f.accruedInterest);
    if (principal > outstanding) throw new UserError(`Only ${toDecimalString(outstanding)} principal is outstanding.`);
    if (principal === 0n && accrued === 0n) throw new UserError("Nothing to settle.");
    const inv = f.kind === "INVESTMENT";
    const cash = principal + accrued;
    const closes = principal === outstanding;
    const label = `${inv ? (closes ? "Maturity" : "Part redemption") : closes ? "Final repayment" : "Repayment"} ${f.reference}`;
    const lines = inv
      ? [
          { accountId: f.bankAccount.accountId, debit: cash, credit: 0n, description: label },
          ...(principal > 0n ? [{ accountId: f.principalAccountId, debit: 0n, credit: principal, description: `${label}: principal` }] : []),
          ...(accrued > 0n ? [{ accountId: f.accruedAccountId, debit: 0n, credit: accrued, description: `${label}: interest` }] : []),
        ]
      : [
          ...(principal > 0n ? [{ accountId: f.principalAccountId, debit: principal, credit: 0n, description: `${label}: principal` }] : []),
          ...(accrued > 0n ? [{ accountId: f.accruedAccountId, debit: accrued, credit: 0n, description: `${label}: interest` }] : []),
          { accountId: f.bankAccount.accountId, debit: 0n, credit: cash, description: label },
        ];
    const n = await tx.facilityTransaction.count({ where: { facilityId: id } });
    const j = await postSourceJournal(tx, actor, { date, description: `${label} · ${f.counterparty}`, source: "TREASURY", reference: f.reference, externalRef: `facility-settle:${f.id}:${n}`, lines });
    await tx.facility.update({ where: { id }, data: { outstanding: toDecimalString(outstanding - principal), accruedInterest: "0", status: closes ? "CLOSED" : "ACTIVE" } });
    await tx.facilityTransaction.create({ data: { tenantId: actor.tenantId, facilityId: id, kind: closes ? "MATURITY" : "REPAYMENT", date, principal: toDecimalString(principal), interest: toDecimalString(accrued), journalId: j.id } });
    await auditTenant({ ...actor, action: "facility.settle", entityType: "Facility", entityId: id, details: { principal: toDecimalString(principal), interest: toDecimalString(accrued), journal: j.number } }, tx);
    await emitEvent(tx, actor.tenantId, "facility.transaction", { facilityId: id, reference: f.reference, kind: closes ? "MATURITY" : "REPAYMENT", principal: toDecimalString(principal), interest: toDecimalString(accrued), journalNumber: j.number });
    return `${label} posted as ${j.number}: ${toDecimalString(cash)} ${inv ? "received" : "paid"}.`;
  }, TX);
}

export async function facilityRegister(tenantId: string, asAt: Date) {
  const list = await db.facility.findMany({ where: { tenantId }, include: { bankAccount: true }, orderBy: [{ status: "asc" }, { maturityDate: "asc" }] });
  const rows = list.map((f) => {
    const outstanding = toMinor(f.outstanding);
    const sinceAccrual = f.status === "ACTIVE" ? simpleInterest(outstanding, f.rateBp, daysBetween(f.accruedTo ?? f.startDate, asAt > f.maturityDate ? f.maturityDate : asAt), f.dayBasis) : 0n;
    return { f, outstanding, accrued: toMinor(f.accruedInterest), unaccrued: sinceAccrual, daysToMaturity: daysBetween(asAt, f.maturityDate), bucket: maturityBucket(f.maturityDate, asAt) };
  });
  const profile = (kind: FacilityKind) => MATURITY_BUCKETS.map((_, i) => rows.filter((r) => r.f.kind === kind && r.f.status === "ACTIVE" && r.bucket === i).reduce((t, r) => t + r.outstanding, 0n));
  return { rows, investments: profile("INVESTMENT"), borrowings: profile("BORROWING") };
}

// ─────────────────────────── FX ───────────────────────────

export async function saveRate(actor: Actor, input: { currency: string; date: string; rate: string }) {
  const currency = input.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new UserError("Use a three-letter currency code, e.g. USD.");
  let scaled: bigint;
  try { scaled = rateToScaled(input.rate); } catch (e) { throw new UserError((e as Error).message); }
  const date = parseDate(input.date);
  const rate = `${scaled / 100_000_000n}.${(scaled % 100_000_000n).toString().padStart(8, "0")}`;
  await db.currencyRate.upsert({ where: { tenantId_currency_date: { tenantId: actor.tenantId, currency, date } }, create: { tenantId: actor.tenantId, currency, date, rate }, update: { rate } });
  await auditTenant({ ...actor, action: "fx_rate.save", details: { currency, date: input.date, rate } });
}

export async function setAccountCurrency(actor: Actor, accountId: string, currency: string | null) {
  const a = await db.account.findFirst({ where: { id: accountId, tenantId: actor.tenantId } });
  if (!a) throw new UserError("Account not found.");
  const c = currency?.trim().toUpperCase() || null;
  if (c && !/^[A-Z]{3}$/.test(c)) throw new UserError("Use a three-letter currency code.");
  if (c && a.type !== "ASSET" && a.type !== "LIABILITY") throw new UserError("Only monetary asset and liability accounts are revalued.");
  await db.account.update({ where: { id: a.id }, data: { currency: c } });
  await auditTenant({ ...actor, action: "account.currency", entityType: "Account", entityId: a.id, details: { code: a.code, currency: c } });
}

export async function rateOn(tenantId: string, currency: string, date: Date) {
  return db.currencyRate.findFirst({ where: { tenantId, currency, date: { lte: date } }, orderBy: { date: "desc" } });
}

/** Foreign-currency accounts with their carrying amount, closing rate and last known foreign balance. */
export async function fxPreview(tenantId: string, date: Date) {
  const accounts = await db.account.findMany({ where: { tenantId, currency: { not: null } }, orderBy: { code: "asc" } });
  return Promise.all(accounts.map(async (a) => {
    const [sum, rate, last] = await Promise.all([
      db.journalLine.aggregate({ where: { tenantId, accountId: a.id, journalEntry: { tenantId, status: "POSTED", date: { lte: date } } }, _sum: { debit: true, credit: true } }),
      rateOn(tenantId, a.currency!, date),
      db.fxRevaluationLine.findFirst({ where: { accountId: a.id, revaluation: { tenantId } }, orderBy: { revaluation: { date: "desc" } } }),
    ]);
    const ledgerNet = toMinor(sum._sum.debit ?? "0") - toMinor(sum._sum.credit ?? "0");
    return { account: a, ledgerNet, rate, lastForeign: last ? toMinor(last.foreignBalance) : null };
  }));
}

/**
 * Post a revaluation at `date`. `balances` are foreign-currency balances in
 * the account's natural direction (an amount owed on a loan is positive).
 */
export async function postRevaluation(actor: Actor, dateStr: string, balances: { accountId: string; foreign: string }[]): Promise<string> {
  const date = parseDate(dateStr);
  const preview = await fxPreview(actor.tenantId, date);
  const items: { accountId: string; foreignNet: Minor; rateScaled: bigint; ledgerNet: Minor; currency: string; rate: string }[] = [];
  for (const b of balances) {
    if (b.foreign.trim() === "") continue;
    const p = preview.find((x) => x.account.id === b.accountId);
    if (!p) throw new UserError("Unknown foreign-currency account.");
    if (!p.rate) throw new UserError(`Enter a ${p.account.currency} rate on or before ${dateStr} first.`);
    let foreign: Minor;
    try { foreign = toMinor(b.foreign); } catch (e) { throw new UserError((e as Error).message); }
    const foreignNet = p.account.type === "LIABILITY" ? -foreign : foreign;
    items.push({ accountId: p.account.id, foreignNet, rateScaled: rateToScaled(p.rate.rate.toString()), ledgerNet: p.ledgerNet, currency: p.account.currency!, rate: p.rate.rate.toString() });
  }
  if (!items.length) throw new UserError("Enter at least one foreign-currency balance.");
  const r = revaluation(items);
  if (r.gains === 0n && r.losses === 0n) throw new UserError("Balances are already at the closing rate; nothing to post.");
  return db.$transaction(async (tx) => {
    const a = await resolveAccounts(tx, actor.tenantId, ["fxGain", "fxLoss"]);
    const lines = [
      ...r.lines.filter((l) => l.difference !== 0n).map((l) => ({ accountId: l.accountId, debit: l.difference > 0n ? l.difference : 0n, credit: l.difference < 0n ? -l.difference : 0n, description: `Revaluation at ${items.find((i) => i.accountId === l.accountId)!.rate}` })),
      ...(r.gains > 0n ? [{ accountId: a.fxGain, debit: 0n, credit: r.gains, description: "Unrealised exchange gain" }] : []),
      ...(r.losses > 0n ? [{ accountId: a.fxLoss, debit: r.losses, credit: 0n, description: "Unrealised exchange loss" }] : []),
    ];
    const n = await tx.fxRevaluation.count({ where: { tenantId: actor.tenantId, date } });
    const j = await postSourceJournal(tx, actor, { date, description: `Foreign currency revaluation ${dateStr}`, source: "TREASURY", reference: `FX-${dateStr}`, externalRef: `fxreval:${dateStr}:${n}`, lines });
    await tx.fxRevaluation.create({
      data: {
        tenantId: actor.tenantId, date, journalId: j.id, totalGain: toDecimalString(r.net), createdById: actor.userId,
        lines: { create: r.lines.map((l) => {
          const it = items.find((i) => i.accountId === l.accountId)!;
          return { accountId: l.accountId, currency: it.currency, foreignBalance: toDecimalString(it.foreignNet < 0n ? -it.foreignNet : it.foreignNet), rate: it.rate, revalued: toDecimalString(l.revalued), ledgerBalance: toDecimalString(l.ledgerNet), difference: toDecimalString(l.difference) };
        }) },
      },
    });
    await auditTenant({ ...actor, action: "fx.revalue", details: { date: dateStr, gains: toDecimalString(r.gains), losses: toDecimalString(r.losses), journal: j.number } }, tx);
    return `Revaluation posted as ${j.number}: gains ${toDecimalString(r.gains)}, losses ${toDecimalString(r.losses)}.`;
  }, TX);
}
