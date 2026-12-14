/**
 * Tax management: VAT and WHT return schedules, PAYE / pension / NHF
 * remittance schedules, and remittance postings.
 *
 * Schedules are built from posted subledger records. A cancelled document
 * appears in the period it was posted and is reversed in the period it was
 * cancelled, so filed periods never change. Each schedule is reconciled to the
 * movement on its ledger control account, so manual journals to a tax account
 * show up as a difference to investigate.
 */
import type { TaxKind } from "@prisma/client";
import { db, type Tx } from "../db";
import { formatMoney, toDecimalString, toMinor, type Minor } from "../accounting/money";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { resolveAccounts, type AccountRole } from "../policies";
import type { ReportTable, Row } from "../reporting/table";
import { parseDate, postSourceJournal, type Actor } from "./ledger";
import { recordApproval, recordRejection, startApproval, type Approver } from "./approvals";
import { emitEvent } from "./webhooks";

const TX = { timeout: 20_000 };
const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

export const TAX_KINDS: Record<TaxKind, { label: string; account: AccountRole }> = {
  VAT: { label: "Value added tax", account: "vatOutput" },
  WHT: { label: "Withholding tax deducted from suppliers", account: "whtPayable" },
  PAYE: { label: "PAYE", account: "payePayable" },
  PENSION: { label: "Pension contributions", account: "pensionPayable" },
  NHF: { label: "National Housing Fund", account: "nhfPayable" },
};

interface Reversal { reversalOfId: string | null; date: Date }
async function reversalsOf(tenantId: string, journalIds: string[]): Promise<Map<string, Reversal>> {
  if (!journalIds.length) return new Map();
  const r = await db.journalEntry.findMany({ where: { tenantId, reversalOfId: { in: journalIds }, status: "POSTED" }, select: { reversalOfId: true, date: true } });
  return new Map(r.map((x) => [x.reversalOfId!, x]));
}

/** Net movement on control accounts in the period, excluding remittances and closing entries. */
async function controlMovement(tenantId: string, from: Date, to: Date, accountIds: string[]): Promise<Map<string, Minor>> {
  const rows = await db.journalLine.groupBy({
    by: ["accountId"],
    where: { tenantId, accountId: { in: accountIds }, journalEntry: { tenantId, status: "POSTED", date: { gte: from, lte: to }, source: { notIn: ["CLOSING", "TAX"] } } },
    _sum: { debit: true, credit: true },
  });
  return new Map(rows.map((r) => [r.accountId, toMinor(r._sum.debit ?? "0") - toMinor(r._sum.credit ?? "0")]));
}

// ─────────────────────────── VAT ───────────────────────────

export interface VatRow { date: Date; number: string; party: string; tin: string | null; net: Minor; vat: Minor; rates: string; cancelled: boolean }

export async function vatSchedule(tenantId: string, from: Date, to: Date) {
  const docs = await db.partyDocument.findMany({
    where: { tenantId, journalId: { not: null }, date: { lte: to } },
    include: { party: true, lines: true },
  });
  const rev = await reversalsOf(tenantId, docs.map((d) => d.journalId!));
  const output: VatRow[] = [], input: VatRow[] = [];
  for (const d of docs) {
    const rates = [...new Set(d.lines.map((l) => (l.taxRateBp / 100).toString() + "%"))].join(", ");
    const base = { number: d.number, party: d.party.name, tin: d.party.tin, rates };
    const list = d.kind === "INVOICE" ? output : input;
    if (d.kind === "BILL" && toMinor(d.taxAmount) === 0n) continue;
    if (d.date >= from) list.push({ ...base, date: d.date, net: toMinor(d.subtotal), vat: toMinor(d.taxAmount), cancelled: false });
    const r = rev.get(d.journalId!);
    if (r && r.date >= from && r.date <= to) list.push({ ...base, date: r.date, net: -toMinor(d.subtotal), vat: -toMinor(d.taxAmount), cancelled: true });
  }
  const byDate = (a: VatRow, b: VatRow) => a.date.getTime() - b.date.getTime() || a.number.localeCompare(b.number);
  output.sort(byDate); input.sort(byDate);
  const sum = (rs: VatRow[], k: "net" | "vat") => rs.reduce((t, r) => t + r[k], 0n);
  const outputVat = sum(output, "vat"), inputVat = sum(input, "vat");
  const a = await resolveAccounts(db, tenantId, ["vatOutput", "vatInput"]);
  const movement = await controlMovement(tenantId, from, to, [a.vatOutput, a.vatInput]);
  return {
    output, input, outputNet: sum(output, "net"), outputVat, inputNet: sum(input, "net"), inputVat, payable: outputVat - inputVat,
    zeroRatedSales: output.filter((r) => r.vat === 0n).reduce((t, r) => t + r.net, 0n),
    ledger: { output: -(movement.get(a.vatOutput) ?? 0n), input: movement.get(a.vatInput) ?? 0n },
  };
}

// ─────────────────────────── WHT ───────────────────────────

export interface WhtRow { date: Date; number: string; party: string; tin: string | null; gross: Minor; wht: Minor; ratePct: string; cancelled: boolean }

export async function whtSchedule(tenantId: string, from: Date, to: Date) {
  const setts = await db.settlement.findMany({ where: { tenantId, journalId: { not: null }, whtAmount: { gt: 0 }, date: { lte: to } }, include: { party: true } });
  const rev = await reversalsOf(tenantId, setts.map((s) => s.journalId!));
  const deducted: WhtRow[] = [], suffered: WhtRow[] = [];
  for (const s of setts) {
    const gross = toMinor(s.amount), wht = toMinor(s.whtAmount);
    const base = { number: s.number, party: s.party.name, tin: s.party.tin, ratePct: gross ? `${(Number((wht * 10000n) / gross) / 100).toFixed(2)}%` : "" };
    const list = s.kind === "PAYMENT" ? deducted : suffered;
    if (s.date >= from) list.push({ ...base, date: s.date, gross, wht, cancelled: false });
    const r = rev.get(s.journalId!);
    if (r && r.date >= from && r.date <= to) list.push({ ...base, date: r.date, gross: -gross, wht: -wht, cancelled: true });
  }
  const t = (rs: WhtRow[]) => rs.reduce((x, r) => x + r.wht, 0n);
  const a = await resolveAccounts(db, tenantId, ["whtPayable", "whtReceivable"]);
  const movement = await controlMovement(tenantId, from, to, [a.whtPayable, a.whtReceivable]);
  return {
    deducted: deducted.sort((x, y) => x.date.getTime() - y.date.getTime()), suffered: suffered.sort((x, y) => x.date.getTime() - y.date.getTime()),
    deductedTotal: t(deducted), sufferedTotal: t(suffered),
    ledger: { payable: -(movement.get(a.whtPayable) ?? 0n), receivable: movement.get(a.whtReceivable) ?? 0n },
  };
}

// ─────────────────────────── Payroll statutory ───────────────────────────

export async function payrollSchedule(tenantId: string, from: Date, to: Date) {
  const slips = await db.payslip.findMany({
    where: { tenantId, payRun: { tenantId, status: "POSTED", payDate: { gte: from, lte: to } } },
    include: { employee: true, payRun: true }, orderBy: [{ payRun: { period: "asc" } }, { employee: { staffNo: "asc" } }],
  });
  const rows = slips.map((s) => ({
    period: s.payRun.period, staffNo: s.employee.staffNo, name: s.employee.name, taxId: s.employee.taxId, pensionPin: s.employee.pensionPin, pfa: s.employee.pfaName,
    gross: toMinor(s.gross), taxable: toMinor(((s.detail as { annualTaxable?: string })?.annualTaxable) ?? "0"), paye: toMinor(s.paye),
    pensionEmployee: toMinor(s.pensionEmployee), pensionEmployer: toMinor(s.pensionEmployer), nhf: toMinor(s.nhf), basic: toMinor(((s.detail as { basic?: string })?.basic) ?? "0"),
  }));
  const sum = (k: "paye" | "pensionEmployee" | "pensionEmployer" | "nhf" | "gross") => rows.reduce((t, r) => t + r[k], 0n);
  return { rows, paye: sum("paye"), pensionEmployee: sum("pensionEmployee"), pensionEmployer: sum("pensionEmployer"), nhf: sum("nhf"), gross: sum("gross") };
}

// ─────────────────────────── Report tables ───────────────────────────

export const SCHEDULES = { vat: "VAT return schedule", wht: "WHT schedule", paye: "PAYE remittance schedule", pension: "Pension remittance schedule", nhf: "NHF remittance schedule" } as const;
export type ScheduleKey = keyof typeof SCHEDULES;

export async function scheduleTable(tenant: { id: string; tin: string | null; baseCurrency: string }, key: ScheduleKey, from: Date, to: Date): Promise<ReportTable> {
  const subtitle = [`For the period ${fmt(from)} to ${fmt(to)} · amounts in ${tenant.baseCurrency}`, `Taxpayer TIN: ${tenant.tin ?? "not set (Organisation settings)"}`];
  const rows: Row[] = [];
  if (key === "vat") {
    const v = await vatSchedule(tenant.id, from, to);
    const block = (title: string, rs: VatRow[]) => {
      rows.push({ cells: [title], style: "heading" });
      for (const r of rs) rows.push({ cells: [fmt(r.date), r.number + (r.cancelled ? " (cancelled)" : ""), r.party, r.tin ?? "", r.rates, r.net, r.vat], indent: 1 });
      rows.push({ cells: [`Total ${title.toLowerCase()}`, "", "", "", "", rs.reduce((t, r) => t + r.net, 0n), rs.reduce((t, r) => t + r.vat, 0n)], style: "subtotal" });
    };
    block("Output VAT (sales)", v.output);
    block("Input VAT (purchases)", v.input);
    rows.push({ cells: ["Net VAT payable / (refundable)", "", "", "", "", null, v.payable], style: "grand" });
    return {
      title: SCHEDULES.vat, subtitle, rows, landscape: true,
      columns: [{ label: "Date", kind: "text" }, { label: "Document", kind: "text" }, { label: "Customer / supplier", kind: "text" }, { label: "TIN", kind: "text" }, { label: "Rate", kind: "text" }, { label: "Net amount", kind: "money" }, { label: "VAT", kind: "money" }],
      notes: [
        `Zero-rated or exempt sales in the period: ${formatMoney(v.zeroRatedSales)}.`,
        `Ledger check: output VAT account movement ${formatMoney(v.ledger.output)} against schedule ${formatMoney(v.outputVat)}${v.ledger.output === v.outputVat ? " (agrees)" : " (DIFFERENCE: investigate journals posted directly to the VAT account)"}; input VAT account movement ${formatMoney(v.ledger.input)} against schedule ${formatMoney(v.inputVat)}${v.ledger.input === v.inputVat ? " (agrees)" : " (DIFFERENCE)"}.`,
      ],
    };
  }
  if (key === "wht") {
    const w = await whtSchedule(tenant.id, from, to);
    const block = (title: string, rs: WhtRow[]) => {
      rows.push({ cells: [title], style: "heading" });
      for (const r of rs) rows.push({ cells: [fmt(r.date), r.number + (r.cancelled ? " (cancelled)" : ""), r.party, r.tin ?? "", r.ratePct, r.gross, r.wht], indent: 1 });
      rows.push({ cells: [`Total ${title.toLowerCase()}`, "", "", "", "", rs.reduce((t, r) => t + r.gross, 0n), rs.reduce((t, r) => t + r.wht, 0n)], style: "subtotal" });
    };
    block("WHT deducted from suppliers (to remit)", w.deducted);
    block("WHT suffered on receipts (credit notes due)", w.suffered);
    return {
      title: SCHEDULES.wht, subtitle, rows, landscape: true,
      columns: [{ label: "Date", kind: "text" }, { label: "Payment", kind: "text" }, { label: "Beneficiary / payer", kind: "text" }, { label: "TIN", kind: "text" }, { label: "Rate", kind: "text" }, { label: "Gross amount", kind: "money" }, { label: "WHT", kind: "money" }],
      notes: [`Ledger check: WHT payable account movement ${formatMoney(w.ledger.payable)} against schedule ${formatMoney(w.deductedTotal)}${w.ledger.payable === w.deductedTotal ? " (agrees)" : " (DIFFERENCE: investigate journals posted directly to the WHT account)"}.`],
    };
  }
  const p = await payrollSchedule(tenant.id, from, to);
  if (key === "paye") {
    for (const r of p.rows) rows.push({ cells: [r.period, r.staffNo, r.name, r.taxId ?? "", r.gross, r.taxable, r.paye] });
    rows.push({ cells: ["Total", "", "", "", p.gross, null, p.paye], style: "grand" });
    return { title: SCHEDULES.paye, subtitle, rows, landscape: true, columns: [{ label: "Period", kind: "text" }, { label: "Staff no", kind: "text" }, { label: "Employee", kind: "text" }, { label: "Tax ID", kind: "text" }, { label: "Gross pay", kind: "money" }, { label: "Annual taxable", kind: "money" }, { label: "PAYE", kind: "money" }] };
  }
  if (key === "pension") {
    for (const r of p.rows.filter((x) => x.pensionEmployee || x.pensionEmployer)) rows.push({ cells: [r.period, r.staffNo, r.name, r.pensionPin ?? "", r.pfa ?? "", r.pensionEmployee, r.pensionEmployer, r.pensionEmployee + r.pensionEmployer] });
    rows.push({ cells: ["Total", "", "", "", "", p.pensionEmployee, p.pensionEmployer, p.pensionEmployee + p.pensionEmployer], style: "grand" });
    return { title: SCHEDULES.pension, subtitle, rows, landscape: true, columns: [{ label: "Period", kind: "text" }, { label: "Staff no", kind: "text" }, { label: "Employee", kind: "text" }, { label: "PIN", kind: "text" }, { label: "PFA", kind: "text" }, { label: "Employee", kind: "money" }, { label: "Employer", kind: "money" }, { label: "Total", kind: "money" }] };
  }
  for (const r of p.rows.filter((x) => x.nhf)) rows.push({ cells: [r.period, r.staffNo, r.name, r.basic, r.nhf] });
  rows.push({ cells: ["Total", "", "", null, p.nhf], style: "grand" });
  return { title: SCHEDULES.nhf, subtitle, rows, columns: [{ label: "Period", kind: "text" }, { label: "Staff no", kind: "text" }, { label: "Employee", kind: "text" }, { label: "Basic", kind: "money" }, { label: "NHF (2.5%)", kind: "money" }] };
}

// ─────────────────────────── Remittances ───────────────────────────

/** Amount due for a kind and period, from the schedules. */
export async function amountDue(tenantId: string, kind: TaxKind, from: Date, to: Date): Promise<{ amount: Minor; offset: Minor }> {
  if (kind === "VAT") { const v = await vatSchedule(tenantId, from, to); return { amount: v.payable, offset: v.inputVat }; }
  if (kind === "WHT") return { amount: (await whtSchedule(tenantId, from, to)).deductedTotal, offset: 0n };
  const p = await payrollSchedule(tenantId, from, to);
  return { amount: kind === "PAYE" ? p.paye : kind === "PENSION" ? p.pensionEmployee + p.pensionEmployer : p.nhf, offset: 0n };
}

export async function createRemittance(actor: Actor, input: { kind: TaxKind; from: string; to: string; date: string; bankAccountId: string; reference?: string }): Promise<{ id: string; message: string }> {
  const from = parseDate(input.from), to = parseDate(input.to), date = parseDate(input.date);
  if (from > to) throw new UserError("The period start must be before its end.");
  const { amount, offset } = await amountDue(actor.tenantId, input.kind, from, to);
  if (amount <= 0n) throw new UserError(input.kind === "VAT" ? "No VAT is payable for this period (input VAT exceeds output VAT). Carry the credit forward." : "Nothing is due for this period.");
  return db.$transaction(async (tx) => {
    const bank = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, tenantId: actor.tenantId, active: true } });
    if (!bank) throw new UserError("Select a bank account.");
    const overlap = await tx.taxRemittance.findFirst({ where: { tenantId: actor.tenantId, kind: input.kind, status: { not: "VOID" }, periodFrom: { lte: to }, periodTo: { gte: from } } });
    if (overlap) throw new UserError(`A ${input.kind} remittance already covers part of this period.`);
    const r = await tx.taxRemittance.create({
      data: { tenantId: actor.tenantId, kind: input.kind, periodFrom: from, periodTo: to, date, amount: toDecimalString(amount), offset: toDecimalString(offset), bankAccountId: bank.id, reference: input.reference?.trim() || null, createdById: actor.userId },
    });
    await auditTenant({ ...actor, action: "tax_remittance.create", entityType: "TaxRemittance", entityId: r.id, details: { kind: input.kind, amount: toDecimalString(amount) } }, tx);
    if (await startApproval(tx, actor.tenantId, "TAX", r.id, amount)) {
      await tx.taxRemittance.update({ where: { id: r.id }, data: { status: "PENDING_APPROVAL", submittedById: actor.userId } });
      return { id: r.id, message: "Remittance submitted for approval." };
    }
    return { id: r.id, message: `Remittance posted as ${await postRemittanceTx(tx, actor, r.id)}.` };
  }, TX);
}

async function postRemittanceTx(tx: Tx, actor: Actor, id: string) {
  const r = await tx.taxRemittance.findFirstOrThrow({ where: { id, tenantId: actor.tenantId }, include: { bankAccount: true } });
  const amount = toMinor(r.amount), offset = toMinor(r.offset);
  const role = TAX_KINDS[r.kind].account;
  const a = await resolveAccounts(tx, actor.tenantId, r.kind === "VAT" ? ["vatOutput", "vatInput"] : [role]);
  const label = `${r.kind} remittance ${r.periodFrom.toISOString().slice(0, 10)} to ${r.periodTo.toISOString().slice(0, 10)}`;
  const lines = r.kind === "VAT"
    ? [
        { accountId: a.vatOutput!, debit: amount + offset, credit: 0n, description: label },
        ...(offset > 0n ? [{ accountId: a.vatInput!, debit: 0n, credit: offset, description: "Input VAT offset" }] : []),
        { accountId: r.bankAccount.accountId, debit: 0n, credit: amount, description: label },
      ]
    : [
        { accountId: a[role]!, debit: amount, credit: 0n, description: label },
        { accountId: r.bankAccount.accountId, debit: 0n, credit: amount, description: label },
      ];
  const j = await postSourceJournal(tx, actor, { date: r.date, description: label, source: "TAX", reference: r.reference ?? undefined, externalRef: `tax:${r.id}`, lines });
  await tx.taxRemittance.update({ where: { id }, data: { status: "POSTED", journalId: j.id, postedAt: new Date() } });
  await auditTenant({ ...actor, action: "tax_remittance.post", entityType: "TaxRemittance", entityId: id, details: { journal: j.number } }, tx);
  await emitEvent(tx, actor.tenantId, "tax.remitted", { remittanceId: id, kind: r.kind, amount: toDecimalString(amount), journalNumber: j.number, periodFrom: r.periodFrom, periodTo: r.periodTo });
  return j.number;
}

export async function approveRemittance(user: Approver, id: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const r = await tx.taxRemittance.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!r || r.status !== "PENDING_APPROVAL") throw new UserError("This remittance is not awaiting approval.");
    const done = await recordApproval(tx, user, "TAX", id, toMinor(r.amount), [r.createdById, r.submittedById]);
    return done ? `Fully approved and posted as ${await postRemittanceTx(tx, user, id)}.` : "Approved. Waiting for the next approval level.";
  }, TX);
}

export async function rejectRemittance(user: Approver, id: string, reason: string) {
  await db.$transaction(async (tx) => {
    const r = await tx.taxRemittance.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!r || r.status !== "PENDING_APPROVAL") throw new UserError("This remittance is not awaiting approval.");
    await recordRejection(tx, user, "TAX", id, toMinor(r.amount), reason);
    await tx.taxRemittance.update({ where: { id }, data: { status: "VOID" } });
  }, TX);
}
