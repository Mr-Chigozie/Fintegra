/**
 * Revenue (customer invoices, receipts) and Expenditure (supplier bills,
 * payments). Documents go DRAFT → PENDING_APPROVAL (when the approval matrix
 * applies) → POSTED → PAID, and post through the central ledger.
 */
import type { PartyDocumentKind, SettlementKind } from "@prisma/client";
import { db, type Tx } from "../db";
import { toDecimalString, toMinor, type Minor } from "../accounting/money";
import { documentJournalLines, priceLines, settlementJournalLines, validateAllocations, type DocLineInput } from "../finance/calc";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { resolveAccounts } from "../policies";
import { isoDate, nextSequence, parseDate, postSourceJournal, reverseJournalTx, type Actor } from "./ledger";
import { recordApproval, recordRejection, startApproval, type Approver } from "./approvals";
import { enforceBudget } from "./budgets";
import { emitEvent } from "./webhooks";

const TX = { timeout: 20_000 };
const docType = (k: PartyDocumentKind) => k; // INVOICE | BILL
const partyKind = (k: PartyDocumentKind) => (k === "INVOICE" ? "CUSTOMER" : "SUPPLIER");

export interface DocumentInput {
  partyId: string;
  date: string;
  dueDate?: string;
  reference?: string;
  description: string;
  lines: DocLineInput[];
  externalRef?: string;
}

async function loadDoc(tx: Tx, tenantId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM "PartyDocument" WHERE id = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
  const d = await tx.partyDocument.findFirst({ where: { id, tenantId }, include: { lines: { orderBy: { lineNo: "asc" } }, party: true } });
  if (!d) throw new UserError("Document not found.");
  return d;
}

export async function saveDocument(actor: Actor, kind: PartyDocumentKind, input: DocumentInput, id?: string): Promise<string> {
  if (!input.description.trim()) throw new UserError("Enter a description.");
  const date = parseDate(input.date);
  const lines = input.lines.filter((l) => l.accountId && Number(String(l.unitPrice).replace(/,/g, "") || 0) !== 0);
  if (!lines.length) throw new UserError("Add at least one line with an account and an amount.");
  let priced: ReturnType<typeof priceLines>;
  try { priced = priceLines(lines); } catch (e) { throw new UserError((e as Error).message); }

  return db.$transaction(async (tx) => {
    const party = await tx.party.findFirst({ where: { id: input.partyId, tenantId: actor.tenantId, kind: partyKind(kind), active: true } });
    if (!party) throw new UserError(`Select a valid ${kind === "INVOICE" ? "customer" : "supplier"}.`);
    const due = input.dueDate ? parseDate(input.dueDate) : new Date(date.getTime() + party.paymentTermsDays * 86_400_000);
    if (due < date) throw new UserError("The due date cannot be before the document date.");
    const accounts = await tx.account.findMany({ where: { tenantId: actor.tenantId, id: { in: lines.map((l) => l.accountId) }, isActive: true, isPostable: true } });
    const ok = new Set(accounts.map((a) => a.id));
    lines.forEach((l, i) => { if (!ok.has(l.accountId)) throw new UserError(`Line ${i + 1}: select an active postable account.`); });
    const depts = [...new Set(lines.map((l) => l.departmentId).filter(Boolean) as string[])];
    if (depts.length && (await tx.department.count({ where: { tenantId: actor.tenantId, id: { in: depts } } })) !== depts.length) throw new UserError("Invalid department selected.");

    const header = {
      partyId: party.id, date, dueDate: due, reference: input.reference?.trim() || null, description: input.description.trim(),
      subtotal: toDecimalString(priced.subtotal), taxAmount: toDecimalString(priced.taxAmount), total: toDecimalString(priced.total),
    };
    let docId: string;
    if (id) {
      const d = await loadDoc(tx, actor.tenantId, id);
      if (d.status !== "DRAFT") throw new UserError("Only drafts can be edited.");
      await tx.partyDocumentLine.deleteMany({ where: { documentId: id, tenantId: actor.tenantId } });
      await tx.partyDocument.update({ where: { id }, data: header });
      docId = id;
    } else {
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: actor.tenantId } });
      const n = await nextSequence(tx, actor.tenantId, kind === "INVOICE" ? "invoice" : "bill");
      const number = kind === "INVOICE" ? `${tenant.invoicePrefix}-${String(n).padStart(6, "0")}` : `BILL-${String(n).padStart(6, "0")}`;
      const d = await tx.partyDocument.create({ data: { ...header, tenantId: actor.tenantId, kind, number, createdById: actor.userId, externalRef: input.externalRef ?? null } });
      docId = d.id;
    }
    await tx.partyDocumentLine.createMany({
      data: priced.lines.map((l, i) => ({
        tenantId: actor.tenantId, documentId: docId, lineNo: i + 1, accountId: l.accountId, departmentId: l.departmentId || null,
        description: l.description || "-", quantity: (Number(l.qty4) / 10000).toFixed(4), unitPrice: toDecimalString(l.unitPriceMinor),
        amount: toDecimalString(l.amount), taxRateBp: l.taxRateBp, taxAmount: toDecimalString(l.taxAmount),
      })),
    });
    await auditTenant({ ...actor, action: `${kind.toLowerCase()}.${id ? "update" : "create"}`, entityType: "PartyDocument", entityId: docId, details: { total: header.total, party: party.name } }, tx);
    return docId;
  }, TX);
}

async function postDocumentTx(tx: Tx, actor: Actor, id: string) {
  const d = await loadDoc(tx, actor.tenantId, id);
  const acc = d.kind === "INVOICE"
    ? await resolveAccounts(tx, actor.tenantId, ["receivables", "vatOutput"]).then((a) => ({ control: a.receivables, tax: a.vatOutput }))
    : await resolveAccounts(tx, actor.tenantId, ["payables", "vatInput"]).then((a) => ({ control: a.payables, tax: a.vatInput }));
  const priced = {
    lines: d.lines.map((l) => ({ accountId: l.accountId, departmentId: l.departmentId, description: l.description, quantity: "1", unitPrice: "0", taxRateBp: l.taxRateBp, qty4: 0n, unitPriceMinor: 0n, amount: toMinor(l.amount), taxAmount: toMinor(l.taxAmount) })),
    subtotal: toMinor(d.subtotal), taxAmount: toMinor(d.taxAmount), total: toMinor(d.total),
  };
  const lines = documentJournalLines(d.kind, priced, acc, `${d.party.code} ${d.party.name} · ${d.number}`);
  const j = await postSourceJournal(tx, actor, {
    date: d.date, description: `${d.kind === "INVOICE" ? "Invoice" : "Bill"} ${d.number} · ${d.party.name}: ${d.description}`,
    source: d.kind === "INVOICE" ? "RECEIVABLES" : "PAYABLES", reference: d.reference ?? d.number, externalRef: `doc:${d.id}`, lines,
  });
  await tx.partyDocument.update({ where: { id }, data: { status: "POSTED", journalId: j.id, postedAt: new Date() } });
  await auditTenant({ ...actor, action: `${d.kind.toLowerCase()}.post`, entityType: "PartyDocument", entityId: id, details: { journal: j.number } }, tx);
  await emitEvent(tx, actor.tenantId, "document.posted", { documentId: id, kind: d.kind, number: d.number, externalRef: d.externalRef, partyCode: d.party.code, date: isoDate(d.date), dueDate: isoDate(d.dueDate), total: d.total.toString(), journalNumber: j.number });
  return j.number;
}

/**
 * Migration: an unpaid invoice or bill carried over from the previous system,
 * posted at the cut-over date against Opening Balance Equity (Dr receivables /
 * Cr 3900 for an invoice; Dr 3900 / Cr payables for a bill). The original
 * date, number and due date are kept for ageing and statements. Skipped if
 * the same externalRef was imported before.
 */
export async function importOpenItem(actor: Actor, kind: PartyDocumentKind, input: {
  partyId: string; cutoverDate: string; originalDate: string; dueDate: string; reference: string; description: string;
  amount: Minor; openingAccountId: string; departmentId?: string | null; externalRef: string;
}): Promise<{ id: string; number: string; skipped: boolean }> {
  const date = parseDate(input.cutoverDate);
  const due = parseDate(input.dueDate);
  if (input.amount <= 0n) throw new UserError("The outstanding amount must be greater than zero.");
  return db.$transaction(async (tx) => {
    const existing = await tx.partyDocument.findFirst({ where: { tenantId: actor.tenantId, externalRef: input.externalRef } });
    if (existing) return { id: existing.id, number: existing.number, skipped: true };
    const party = await tx.party.findFirst({ where: { id: input.partyId, tenantId: actor.tenantId, kind: partyKind(kind) } });
    if (!party) throw new UserError(`Unknown ${kind === "INVOICE" ? "customer" : "supplier"}.`);
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: actor.tenantId } });
    const n = await nextSequence(tx, actor.tenantId, kind === "INVOICE" ? "invoice" : "bill");
    const number = kind === "INVOICE" ? `${tenant.invoicePrefix}-${String(n).padStart(6, "0")}` : `BILL-${String(n).padStart(6, "0")}`;
    const amount = toDecimalString(input.amount);
    const d = await tx.partyDocument.create({
      data: {
        tenantId: actor.tenantId, kind, number, partyId: party.id, date, dueDate: due, reference: input.reference,
        description: `Opening balance: ${input.reference} of ${input.originalDate}${input.description ? ` · ${input.description}` : ""}`,
        subtotal: amount, taxAmount: "0", total: amount, createdById: actor.userId, externalRef: input.externalRef,
      },
    });
    await tx.partyDocumentLine.create({
      data: { tenantId: actor.tenantId, documentId: d.id, lineNo: 1, accountId: input.openingAccountId, departmentId: input.departmentId ?? null, description: `Opening balance ${input.reference}`, quantity: "1", unitPrice: amount, amount, taxRateBp: 0, taxAmount: "0" },
    });
    await postDocumentTx(tx, actor, d.id);
    return { id: d.id, number, skipped: false };
  }, TX);
}

/** Submit: budget control for bills, then approval matrix or immediate posting. */
export async function submitDocument(actor: Actor, id: string): Promise<{ message: string; warnings: string[] }> {
  return db.$transaction(async (tx) => {
    const d = await loadDoc(tx, actor.tenantId, id);
    if (d.status !== "DRAFT") throw new UserError("Only drafts can be submitted.");
    const warnings = d.kind === "BILL"
      ? await enforceBudget(tx, actor.tenantId, d.date, d.lines.map((l) => ({ accountId: l.accountId, departmentId: l.departmentId, amount: toMinor(l.amount) })), d.id)
      : [];
    if (await startApproval(tx, actor.tenantId, docType(d.kind), d.id, toMinor(d.total))) {
      await tx.partyDocument.update({ where: { id }, data: { status: "PENDING_APPROVAL", submittedById: actor.userId } });
      await auditTenant({ ...actor, action: `${d.kind.toLowerCase()}.submit`, entityType: "PartyDocument", entityId: id }, tx);
      return { message: "Submitted for approval.", warnings };
    }
    return { message: `Posted as ${await postDocumentTx(tx, actor, id)}.`, warnings };
  }, TX);
}

export async function approveDocument(user: Approver, id: string, comment?: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const d = await loadDoc(tx, user.tenantId, id);
    if (d.status !== "PENDING_APPROVAL") throw new UserError("This document is not awaiting approval.");
    const done = await recordApproval(tx, user, docType(d.kind), id, toMinor(d.total), [d.createdById, d.submittedById], comment);
    if (!done) return "Approved. The next approval level has been notified in the approvals inbox.";
    if (d.kind === "BILL") await enforceBudget(tx, user.tenantId, d.date, d.lines.map((l) => ({ accountId: l.accountId, departmentId: l.departmentId, amount: toMinor(l.amount) })), d.id);
    return `Fully approved and posted as ${await postDocumentTx(tx, user, id)}.`;
  }, TX);
}

export async function rejectDocument(user: Approver, id: string, reason: string) {
  await db.$transaction(async (tx) => {
    const d = await loadDoc(tx, user.tenantId, id);
    if (d.status !== "PENDING_APPROVAL") throw new UserError("This document is not awaiting approval.");
    await recordRejection(tx, user, docType(d.kind), id, toMinor(d.total), reason);
    await tx.partyDocument.update({ where: { id }, data: { status: "DRAFT", submittedById: null } });
  }, TX);
}

export async function voidDraftDocument(actor: Actor, id: string) {
  await db.$transaction(async (tx) => {
    const d = await loadDoc(tx, actor.tenantId, id);
    if (d.status !== "DRAFT") throw new UserError("Only drafts can be voided. Posted documents are corrected by reversing their journal.");
    await tx.partyDocument.update({ where: { id }, data: { status: "VOID" } });
    await auditTenant({ ...actor, action: `${d.kind.toLowerCase()}.void`, entityType: "PartyDocument", entityId: id }, tx);
  }, TX);
}

/** Cancel a posted, unpaid document: its journal is reversed and the document voided. */
export async function cancelPostedDocument(actor: Actor, id: string, dateStr: string, reason: string) {
  await db.$transaction(async (tx) => {
    const d = await loadDoc(tx, actor.tenantId, id);
    if (d.status !== "POSTED" || !d.journalId) throw new UserError("Only a posted document can be cancelled.");
    if (toMinor(d.amountPaid) !== 0n) throw new UserError("Cancel its receipts or payments first.");
    const live = await tx.settlementAllocation.count({ where: { documentId: id, settlement: { status: { in: ["DRAFT", "PENDING_APPROVAL"] } } } });
    if (live) throw new UserError("A receipt or payment awaiting approval is allocated to this document.");
    await reverseJournalTx(tx, actor, d.journalId, dateStr, `Cancel ${d.number}: ${reason}`, { fromSource: true });
    await tx.partyDocument.update({ where: { id }, data: { status: "VOID" } });
    await auditTenant({ ...actor, action: `${d.kind.toLowerCase()}.cancel`, entityType: "PartyDocument", entityId: id, details: { reason } }, tx);
    await emitEvent(tx, actor.tenantId, "document.cancelled", { documentId: id, kind: d.kind, number: d.number, externalRef: d.externalRef, reason });
  }, TX);
}

// ─────────────────────────── Settlements ───────────────────────────

export interface SettlementInput {
  kind: SettlementKind;
  partyId: string;
  bankAccountId: string;
  date: string;
  reference?: string;
  description?: string;
  wht: string;
  allocations: { documentId: string; amount: string }[];
}

export async function createSettlement(actor: Actor, input: SettlementInput): Promise<{ id: string; message: string }> {
  const date = parseDate(input.date);
  const docKind: PartyDocumentKind = input.kind === "RECEIPT" ? "INVOICE" : "BILL";
  return db.$transaction(async (tx) => {
    const party = await tx.party.findFirst({ where: { id: input.partyId, tenantId: actor.tenantId, kind: partyKind(docKind) } });
    if (!party) throw new UserError("Select a valid party.");
    const bank = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, tenantId: actor.tenantId, active: true } });
    if (!bank) throw new UserError("Select a bank account.");
    const wanted = input.allocations.filter((a) => Number(a.amount.replace(/,/g, "") || 0) > 0);
    const docs = await tx.partyDocument.findMany({ where: { tenantId: actor.tenantId, partyId: party.id, kind: docKind, status: "POSTED", id: { in: wanted.map((a) => a.documentId) } } });
    const byId = new Map(docs.map((d) => [d.id, d]));
    let total: Minor, wht: Minor;
    try {
      total = validateAllocations(wanted.map((a) => {
        const d = byId.get(a.documentId);
        if (!d) throw new Error("An allocated document is not open for this party.");
        return { documentId: a.documentId, amount: toMinor(a.amount), outstanding: toMinor(d.total) - toMinor(d.amountPaid) };
      }));
      wht = toMinor(input.wht || "0");
      if (wht < 0n || wht >= total) throw new Error("Withholding tax must be less than the amount.");
    } catch (e) { throw new UserError((e as Error).message); }

    const n = await nextSequence(tx, actor.tenantId, input.kind === "RECEIPT" ? "receipt" : "payment");
    const s = await tx.settlement.create({
      data: {
        tenantId: actor.tenantId, kind: input.kind, number: `${input.kind === "RECEIPT" ? "RCT" : "PAY"}-${String(n).padStart(6, "0")}`,
        partyId: party.id, bankAccountId: bank.id, date, amount: toDecimalString(total), whtAmount: toDecimalString(wht),
        reference: input.reference?.trim() || null, description: input.description?.trim() || null, createdById: actor.userId,
        allocations: { create: wanted.map((a) => ({ tenantId: actor.tenantId, documentId: a.documentId, amount: toDecimalString(toMinor(a.amount)) })) },
      },
    });
    await auditTenant({ ...actor, action: `${input.kind.toLowerCase()}.create`, entityType: "Settlement", entityId: s.id, details: { amount: toDecimalString(total), party: party.name } }, tx);
    if (await startApproval(tx, actor.tenantId, input.kind, s.id, total)) {
      await tx.settlement.update({ where: { id: s.id }, data: { status: "PENDING_APPROVAL", submittedById: actor.userId } });
      return { id: s.id, message: `${s.number} submitted for approval.` };
    }
    return { id: s.id, message: `${s.number} posted as ${await postSettlementTx(tx, actor, s.id)}.` };
  }, TX);
}

async function postSettlementTx(tx: Tx, actor: Actor, id: string) {
  await tx.$queryRaw`SELECT id FROM "Settlement" WHERE id = ${id} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
  const s = await tx.settlement.findFirstOrThrow({ where: { id, tenantId: actor.tenantId }, include: { allocations: true, party: true, bankAccount: true } });
  // Re-check outstanding balances at posting time (another settlement may have paid them)
  for (const a of s.allocations) {
    await tx.$queryRaw`SELECT id FROM "PartyDocument" WHERE id = ${a.documentId} FOR UPDATE`;
    const d = await tx.partyDocument.findFirstOrThrow({ where: { id: a.documentId, tenantId: actor.tenantId } });
    const outstanding = toMinor(d.total) - toMinor(d.amountPaid);
    if (d.status !== "POSTED" || toMinor(a.amount) > outstanding) throw new UserError(`${d.number} no longer has ${toDecimalString(toMinor(a.amount))} outstanding.`);
    const paid = toMinor(d.amountPaid) + toMinor(a.amount);
    await tx.partyDocument.update({ where: { id: d.id }, data: { amountPaid: toDecimalString(paid), status: paid === toMinor(d.total) ? "PAID" : "POSTED" } });
  }
  const receipt = s.kind === "RECEIPT";
  const acc = receipt
    ? await resolveAccounts(tx, actor.tenantId, ["receivables", "whtReceivable"]).then((a) => ({ control: a.receivables, wht: a.whtReceivable }))
    : await resolveAccounts(tx, actor.tenantId, ["payables", "whtPayable"]).then((a) => ({ control: a.payables, wht: a.whtPayable }));
  const lines = settlementJournalLines(s.kind, toMinor(s.amount), toMinor(s.whtAmount), { bank: s.bankAccount.accountId, ...acc }, `${s.party.name} · ${s.number}`);
  const j = await postSourceJournal(tx, actor, {
    date: s.date, description: `${receipt ? "Receipt from" : "Payment to"} ${s.party.name} · ${s.number}`,
    source: receipt ? "RECEIVABLES" : "PAYABLES", reference: s.reference ?? s.number, externalRef: `settlement:${s.id}`, lines,
  });
  await tx.settlement.update({ where: { id }, data: { status: "POSTED", journalId: j.id, postedAt: new Date() } });
  await auditTenant({ ...actor, action: `${s.kind.toLowerCase()}.post`, entityType: "Settlement", entityId: id, details: { journal: j.number } }, tx);
  await emitEvent(tx, actor.tenantId, "settlement.posted", { settlementId: id, kind: s.kind, number: s.number, partyCode: s.party.code, date: isoDate(s.date), amount: s.amount.toString(), wht: s.whtAmount.toString(), journalNumber: j.number, allocations: s.allocations.map((a) => ({ documentId: a.documentId, amount: a.amount.toString() })) });
  return j.number;
}

export async function approveSettlement(user: Approver, id: string, comment?: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const s = await tx.settlement.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!s || s.status !== "PENDING_APPROVAL") throw new UserError("This payment is not awaiting approval.");
    const done = await recordApproval(tx, user, s.kind, id, toMinor(s.amount), [s.createdById, s.submittedById], comment);
    return done ? `Fully approved and posted as ${await postSettlementTx(tx, user, id)}.` : "Approved. Waiting for the next approval level.";
  }, TX);
}

export async function rejectSettlement(user: Approver, id: string, reason: string) {
  await db.$transaction(async (tx) => {
    const s = await tx.settlement.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!s || s.status !== "PENDING_APPROVAL") throw new UserError("This payment is not awaiting approval.");
    await recordRejection(tx, user, s.kind, id, toMinor(s.amount), reason);
    // A rejected settlement is cancelled; allocations are released by voiding it
    await tx.settlement.update({ where: { id }, data: { status: "VOID" } });
  }, TX);
}

/** Cancel a posted receipt/payment: reverse its journal and restore the documents' balances. */
export async function cancelPostedSettlement(actor: Actor, id: string, dateStr: string, reason: string) {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Settlement" WHERE id = ${id} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
    const s = await tx.settlement.findFirst({ where: { id, tenantId: actor.tenantId }, include: { allocations: true } });
    if (!s || s.status !== "POSTED" || !s.journalId) throw new UserError("Only a posted receipt or payment can be cancelled.");
    for (const a of s.allocations) {
      await tx.$queryRaw`SELECT id FROM "PartyDocument" WHERE id = ${a.documentId} FOR UPDATE`;
      const d = await tx.partyDocument.findFirstOrThrow({ where: { id: a.documentId, tenantId: actor.tenantId } });
      await tx.partyDocument.update({ where: { id: d.id }, data: { amountPaid: toDecimalString(toMinor(d.amountPaid) - toMinor(a.amount)), status: "POSTED" } });
    }
    await reverseJournalTx(tx, actor, s.journalId, dateStr, `Cancel ${s.number}: ${reason}`, { fromSource: true });
    await tx.settlement.update({ where: { id }, data: { status: "VOID" } });
    await auditTenant({ ...actor, action: `${s.kind.toLowerCase()}.cancel`, entityType: "Settlement", entityId: id, details: { reason } }, tx);
    await emitEvent(tx, actor.tenantId, "settlement.cancelled", { settlementId: id, kind: s.kind, number: s.number, reason });
  }, TX);
}

// ─────────────────────────── Queries ───────────────────────────

export async function openDocuments(tenantId: string, kind: PartyDocumentKind, partyId?: string) {
  const docs = await db.partyDocument.findMany({
    where: { tenantId, kind, status: "POSTED", ...(partyId ? { partyId } : {}) },
    include: { party: true }, orderBy: { dueDate: "asc" },
  });
  return docs.map((d) => ({ ...d, outstanding: toMinor(d.total) - toMinor(d.amountPaid) })).filter((d) => d.outstanding > 0n);
}

export const docIso = (d: Date) => isoDate(d);
