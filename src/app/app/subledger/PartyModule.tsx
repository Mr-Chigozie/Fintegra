import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { AGEING_BUCKETS, ageing } from "@/lib/finance/calc";
import { openDocuments } from "@/lib/services/subledger";
import { Card, Empty, Field, Flash, PageHeader, Stat, StatusBadge, fmtDate, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff, Tabs } from "@/components/enterprise";
import { savePartyAction } from "../enterprise-actions";

export type Side = "revenue" | "expenditure";
export const SIDE = {
  revenue: { title: "Revenue & receivables", party: "Customer", parties: "Customers", doc: "Invoice", docs: "Invoices", settle: "Receipt", settles: "Receipts", partyKind: "CUSTOMER", docKind: "INVOICE", settleKind: "RECEIPT", module: "receivables", perm: "revenue.manage" },
  expenditure: { title: "Expenditure & payables", party: "Supplier", parties: "Suppliers", doc: "Bill", docs: "Bills", settle: "Payment", settles: "Payment requests", partyKind: "SUPPLIER", docKind: "BILL", settleKind: "PAYMENT", module: "payables", perm: "expenditure.manage" },
} as const;

export async function PartyModule({ side, searchParams }: { side: Side; searchParams: SearchParams }) {
  const S = SIDE[side];
  const ctx = await requireTenant();
  const p = await searchParams;
  const view = sp(p.view) || "documents";
  const root = `/app/${side}`;
  const cur = ctx.tenant.baseCurrency;
  if (!ctx.modules.has(S.module)) return <><PageHeader title={S.title} /><ModuleOff module={S.module} /></>;
  const manage = ctx.permissions.has(S.perm) && ctx.access.level === "FULL";
  const tid = ctx.tenant.id;

  const [open, parties, docs, settlements] = await Promise.all([
    openDocuments(tid, S.docKind),
    db.party.findMany({ where: { tenantId: tid, kind: S.partyKind }, orderBy: { code: "asc" } }),
    view === "documents" ? db.partyDocument.findMany({ where: { tenantId: tid, kind: S.docKind }, include: { party: true }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 200 }) : [],
    view === "settlements" ? db.settlement.findMany({ where: { tenantId: tid, kind: S.settleKind }, include: { party: true, bankAccount: true }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 200 }) : [],
  ]);
  const today = new Date();
  const buckets = ageing(open, today);
  const outstanding = buckets.reduce((t, b) => t + b, 0n);
  const overdue = outstanding - buckets[0];
  const m = (v: bigint) => formatMoney(v, cur);

  return (
    <>
      <PageHeader
        title={S.title}
        subtitle={side === "revenue" ? "Billing, receivables and revenue monitoring. Posted invoices and receipts flow to the general ledger." : "Expenditure recording, supplier bills and payment approvals, checked against approved budgets."}
        actions={manage ? <>
          <Link href={`${root}/documents/new`} className="btn-primary">New {S.doc.toLowerCase()}</Link>
          <Link href={`${root}/settlements/new`} className="btn-secondary">New {S.settle.toLowerCase()}</Link>
        </> : null}
      />
      <Flash searchParams={searchParams} />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Stat label={`Outstanding ${side === "revenue" ? "receivables" : "payables"}`} value={m(outstanding)} />
        <Stat label="Overdue" value={m(overdue)} tone={overdue > 0n ? "bad" : "default"} />
        <Stat label={`Open ${S.docs.toLowerCase()}`} value={String(open.length)} />
        <Stat label={S.parties} value={String(parties.length)} />
      </div>
      <Tabs current={`${root}?view=${view}`} tabs={([["documents", S.docs], ["settlements", side === "revenue" ? "Receipts" : "Payments"], ["ageing", "Ageing"], ["parties", S.parties]] as const).map(([v, l]) => [`${root}?view=${v}`, l] as [string, string])} />

      {view === "documents" && (
        <Card pad={false}>
          {docs.length === 0 ? <Empty>No {S.docs.toLowerCase()} yet.</Empty> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Number</th><th>{S.party}</th><th>Description</th><th>Due</th><th>Status</th><th className="text-right">Total</th><th className="text-right">Outstanding</th></tr></thead>
              <tbody>
                {docs.map((d) => {
                  const out = toMinor(d.total) - toMinor(d.amountPaid);
                  return (
                    <tr key={d.id}>
                      <td className="whitespace-nowrap">{fmtDate(d.date)}</td>
                      <td><Link className="link" href={`${root}/documents/${d.id}`}>{d.number}</Link></td>
                      <td>{d.party.name}</td>
                      <td className="max-w-xs truncate">{d.description}</td>
                      <td className={`whitespace-nowrap ${d.status === "POSTED" && d.dueDate < today ? "text-red-700" : ""}`}>{fmtDate(d.dueDate)}</td>
                      <td><StatusBadge status={d.status} /></td>
                      <td className="num">{m(toMinor(d.total))}</td>
                      <td className="num">{d.status === "POSTED" ? m(out) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {view === "settlements" && (
        <Card pad={false}>
          {settlements.length === 0 ? <Empty>None yet.</Empty> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Number</th><th>{S.party}</th><th>Bank</th><th>Reference</th><th>Status</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {settlements.map((s) => (
                  <tr key={s.id}>
                    <td className="whitespace-nowrap">{fmtDate(s.date)}</td>
                    <td><Link className="link" href={`${root}/settlements/${s.id}`}>{s.number}</Link></td>
                    <td>{s.party.name}</td><td>{s.bankAccount.name}</td><td className="text-slate-500">{s.reference}</td>
                    <td><StatusBadge status={s.status} /></td><td className="num">{m(toMinor(s.amount))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {view === "ageing" && (
        <Card title={`Ageing as at ${fmtDate(today)}`} pad={false}>
          {open.length === 0 ? <Empty>Nothing outstanding.</Empty> : (() => {
            const byParty = new Map<string, { name: string; items: typeof open }>();
            for (const d of open) byParty.set(d.partyId, { name: d.party.name, items: [...(byParty.get(d.partyId)?.items ?? []), d] });
            return (
              <table className="table">
                <thead><tr><th>{S.party}</th>{AGEING_BUCKETS.map((b) => <th key={b} className="text-right">{b}</th>)}<th className="text-right">Total</th></tr></thead>
                <tbody>
                  {[...byParty.entries()].map(([id, v]) => {
                    const b = ageing(v.items, today);
                    return <tr key={id}><td>{v.name}</td>{b.map((x, i) => <td key={i} className="num">{formatMoney(x, undefined, { blankZero: true })}</td>)}<td className="num font-medium">{formatMoney(b.reduce((t, x) => t + x, 0n))}</td></tr>;
                  })}
                  <tr className="font-semibold"><td>Total</td>{buckets.map((x, i) => <td key={i} className="num">{formatMoney(x)}</td>)}<td className="num">{formatMoney(outstanding)}</td></tr>
                </tbody>
              </table>
            );
          })()}
        </Card>
      )}

      {view === "parties" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card pad={false} className="lg:col-span-2">
            {parties.length === 0 ? <Empty>No {S.parties.toLowerCase()} yet.</Empty> : (
              <table className="table">
                <thead><tr><th>Code</th><th>Name</th><th>Email</th><th>TIN</th><th className="text-right">Terms</th><th className="text-right">Outstanding</th></tr></thead>
                <tbody>
                  {parties.map((x) => (
                    <tr key={x.id} className={x.active ? "" : "opacity-50"}>
                      <td className="font-mono text-xs">{x.code}</td><td><Link className="link" href={`/app/statements?party=${x.id}`} title="Statement of account">{x.name}</Link></td><td className="text-slate-500">{x.email}</td><td className="text-slate-500">{x.tin}</td>
                      <td className="num">{x.paymentTermsDays} days</td>
                      <td className="num">{formatMoney(open.filter((d) => d.partyId === x.id).reduce((t, d) => t + d.outstanding, 0n), undefined, { blankZero: true })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {manage && (
            <Card title={`Add ${S.party.toLowerCase()}`}>
              <form action={savePartyAction} className="space-y-3">
                <input type="hidden" name="kind" value={S.partyKind} />
                <div className="grid grid-cols-3 gap-2">
                  <Field label="Code"><input name="code" required className="input" /></Field>
                  <Field label="Name" className="col-span-2"><input name="name" required className="input" /></Field>
                </div>
                <Field label="Email"><input name="email" type="email" className="input" /></Field>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Phone"><input name="phone" className="input" /></Field>
                  <Field label="TIN"><input name="tin" className="input" /></Field>
                </div>
                <Field label="Address"><input name="address" className="input" /></Field>
                {side === "expenditure" && <div className="grid grid-cols-2 gap-2">
                  <Field label="Bank"><input name="bankName" className="input" /></Field>
                  <Field label="Account no."><input name="bankAccountNo" className="input" /></Field>
                </div>}
                <Field label="Payment terms (days)"><input name="paymentTermsDays" type="number" min={0} max={365} defaultValue={30} className="input" /></Field>
                <SubmitButton>Add</SubmitButton>
              </form>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
