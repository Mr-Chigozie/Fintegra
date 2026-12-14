/**
 * Statements of account for customers and suppliers, as at any date.
 * Built from posted invoices/bills and receipts/payments; a cancelled item
 * appears on its posting date and its cancellation appears on the reversal
 * date, so historic statements never change.
 */
import "server-only";
import { db } from "../db";
import { formatMoney, toMinor, type Minor } from "../accounting/money";
import { AGEING_BUCKETS, ageingBucket } from "../finance/calc";
import type { ReportTable, Row } from "../reporting/table";

export interface SoaEntry { partyId: string; date: Date; kind: string; number: string; description: string; increase: Minor; decrease: Minor; docId?: string; settlementId?: string; cancellation?: boolean }

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

/** Every movement on the parties' accounts up to `to`, oldest first. */
export async function partyEntries(tenantId: string, to: Date, partyIds?: string[]): Promise<SoaEntry[]> {
  const partyFilter = partyIds ? { partyId: { in: partyIds } } : {};
  const [docs, setts] = await Promise.all([
    db.partyDocument.findMany({ where: { tenantId, ...partyFilter, journalId: { not: null }, date: { lte: to } } }),
    db.settlement.findMany({ where: { tenantId, ...partyFilter, journalId: { not: null }, date: { lte: to } } }),
  ]);
  const journalIds = [...docs, ...setts].map((x) => x.journalId!).filter(Boolean);
  const reversals = journalIds.length
    ? await db.journalEntry.findMany({ where: { tenantId, reversalOfId: { in: journalIds }, status: "POSTED" }, select: { reversalOfId: true, date: true, number: true } })
    : [];
  const rev = new Map(reversals.map((r) => [r.reversalOfId!, r]));
  const out: SoaEntry[] = [];
  for (const d of docs) {
    const total = toMinor(d.total);
    const label = d.kind === "INVOICE" ? "Invoice" : "Bill";
    out.push({ partyId: d.partyId, date: d.date, kind: label, number: d.number, description: d.description, increase: total, decrease: 0n, docId: d.id });
    const r = rev.get(d.journalId!);
    if (r && r.date <= to) out.push({ partyId: d.partyId, date: r.date, kind: `${label} cancelled`, number: d.number, description: `Cancellation (${r.number})`, increase: 0n, decrease: total, docId: d.id, cancellation: true });
  }
  for (const s of setts) {
    const amt = toMinor(s.amount), wht = toMinor(s.whtAmount);
    const label = s.kind === "RECEIPT" ? "Receipt" : "Payment";
    const desc = `${s.description ?? s.reference ?? label}${wht > 0n ? ` (incl. WHT ${formatMoney(wht)})` : ""}`;
    out.push({ partyId: s.partyId, date: s.date, kind: label, number: s.number, description: desc, increase: 0n, decrease: amt, settlementId: s.id });
    const r = rev.get(s.journalId!);
    if (r && r.date <= to) out.push({ partyId: s.partyId, date: r.date, kind: `${label} cancelled`, number: s.number, description: `Cancellation (${r.number})`, increase: amt, decrease: 0n, settlementId: s.id, cancellation: true });
  }
  return out.sort((a, b) => a.date.getTime() - b.date.getTime() || (a.cancellation ? 1 : 0) - (b.cancellation ? 1 : 0) || a.number.localeCompare(b.number));
}

/** Amount owed by each customer / to each supplier at a date. */
export async function partyBalances(tenantId: string, asAt: Date): Promise<Map<string, Minor>> {
  const out = new Map<string, Minor>();
  for (const e of await partyEntries(tenantId, asAt)) out.set(e.partyId, (out.get(e.partyId) ?? 0n) + e.increase - e.decrease);
  return out;
}

/** Outstanding per document at a date: total less allocations from settlements posted (and not cancelled) by then. */
async function openItemsAt(tenantId: string, partyId: string, asAt: Date, entries: SoaEntry[]) {
  const docs = await db.partyDocument.findMany({ where: { tenantId, partyId, journalId: { not: null }, date: { lte: asAt } }, include: { allocations: { include: { settlement: true } } } });
  const cancelled = new Set(entries.filter((e) => e.cancellation && e.docId).map((e) => e.docId));
  const cancelledSettlements = new Set(entries.filter((e) => e.cancellation && e.settlementId).map((e) => e.settlementId));
  return docs.filter((d) => !cancelled.has(d.id)).map((d) => {
    const paid = d.allocations
      .filter((a) => a.settlement.journalId && a.settlement.date <= asAt && !cancelledSettlements.has(a.settlementId))
      .reduce((t, a) => t + toMinor(a.amount), 0n);
    return { doc: d, outstanding: toMinor(d.total) - paid };
  }).filter((x) => x.outstanding !== 0n).sort((a, b) => a.doc.dueDate.getTime() - b.doc.dueDate.getTime());
}

export async function statementOfAccount(tenantId: string, partyId: string, from: Date, to: Date) {
  const party = await db.party.findFirst({ where: { id: partyId, tenantId } });
  if (!party) return null;
  const entries = await partyEntries(tenantId, to, [partyId]);
  const opening = entries.filter((e) => e.date < from).reduce((t, e) => t + e.increase - e.decrease, 0n);
  let bal = opening;
  const lines = entries.filter((e) => e.date >= from).map((e) => { bal += e.increase - e.decrease; return { ...e, balance: bal }; });
  const open = await openItemsAt(tenantId, partyId, to, entries);
  const ageing = AGEING_BUCKETS.map(() => 0n);
  for (const o of open) ageing[ageingBucket(o.doc.dueDate, to)] += o.outstanding;
  return { party, opening, lines, closing: bal, open, ageing };
}

export function statementOfAccountTable(soa: NonNullable<Awaited<ReturnType<typeof statementOfAccount>>>, from: Date, to: Date, currency: string): ReportTable {
  const customer = soa.party.kind === "CUSTOMER";
  const rows: Row[] = [
    { cells: [fmt(from), "", "", "Balance brought forward", null, null, soa.opening], style: "subtotal" },
    ...soa.lines.map((l) => ({ cells: [fmt(l.date), l.kind, l.number, l.description, l.increase || null, l.decrease || null, l.balance] as Row["cells"] })),
    { cells: [fmt(to), "", "", customer ? "Balance due from you" : "Balance due to you", null, null, soa.closing], style: "grand" },
    { cells: [], style: "blank" },
    { cells: ["Ageing", "", "", "", null, null, null], style: "heading" },
    ...AGEING_BUCKETS.map((b, i) => ({ cells: ["", b, "", "", null, null, soa.ageing[i]] as Row["cells"] })),
  ];
  return {
    title: customer ? "Statement of account" : "Supplier statement of account",
    subtitle: [`For the period ${fmt(from)} to ${fmt(to)} · amounts in ${currency}`],
    info: [
      [customer ? "Customer" : "Supplier", `${soa.party.code} · ${soa.party.name}`],
      ["Statement date", fmt(to)],
      ["Address", soa.party.address ?? "—"],
      ["TIN", soa.party.tin ?? "—"],
      ["Payment terms", `${soa.party.paymentTermsDays} days`],
      ["Balance", formatMoney(soa.closing, currency)],
    ],
    columns: [
      { label: "Date", kind: "text" }, { label: "Type", kind: "text" }, { label: "Number", kind: "text" }, { label: "Details", kind: "text" },
      { label: customer ? "Invoiced" : "Billed", kind: "money" }, { label: customer ? "Received" : "Paid", kind: "money" }, { label: "Balance", kind: "money" },
    ],
    rows,
    notes: [customer ? "Please quote the invoice number with your payment. Contact us within 14 days about any difference." : "This statement shows our record of the account. Please advise of any difference."],
    landscape: false,
  };
}
