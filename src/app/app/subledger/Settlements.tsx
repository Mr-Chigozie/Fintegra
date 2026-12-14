import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toDecimalString, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { openDocuments } from "@/lib/services/subledger";
import { Card, Empty, Field, Flash, PageHeader, StatusBadge, fmtDate, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ApprovalPanel, CancelPosted, ModuleOff } from "@/components/enterprise";
import { createSettlementAction, settlementWorkflowAction } from "../enterprise-actions";
import { SIDE, type Side } from "./PartyModule";

export async function NewSettlementPage({ side, searchParams }: { side: Side; searchParams: SearchParams }) {
  const S = SIDE[side];
  const ctx = await requireTenant(S.perm);
  if (!ctx.modules.has(S.module)) return <ModuleOff module={S.module} />;
  const p = await searchParams;
  const partyId = sp(p.party);
  const tid = ctx.tenant.id;
  const [parties, banks, open] = await Promise.all([
    db.party.findMany({ where: { tenantId: tid, kind: S.partyKind }, orderBy: { name: "asc" } }),
    db.bankAccount.findMany({ where: { tenantId: tid, active: true }, orderBy: { name: "asc" } }),
    partyId ? openDocuments(tid, S.docKind, partyId) : Promise.resolve([]),
  ]);
  return (
    <>
      <PageHeader title={`New ${S.settle.toLowerCase()}`} subtitle={side === "revenue" ? "Record money received and allocate it to open invoices." : "Request a supplier payment against approved bills. Payments follow the approval matrix before they post."} />
      <Flash searchParams={searchParams} />
      <form className="mb-6 flex items-end gap-2">
        <Field label={S.party}>
          <select name="party" defaultValue={partyId} className="input min-w-72">
            <option value="">Select…</option>
            {parties.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}
          </select>
        </Field>
        <button className="btn-secondary">Show open {S.docs.toLowerCase()}</button>
      </form>
      {banks.length === 0 && <Card><p className="text-sm">Set up a bank account first under <Link className="link" href="/app/treasury">Treasury</Link>.</p></Card>}
      {partyId && banks.length > 0 && (
        open.length === 0 ? <Card><Empty>No posted {S.docs.toLowerCase()} are outstanding for this {S.party.toLowerCase()}.</Empty></Card> : (
          <form action={createSettlementAction} className="space-y-6">
            <input type="hidden" name="kind" value={S.settleKind} />
            <input type="hidden" name="partyId" value={partyId} />
            <Card>
              <div className="grid gap-4 sm:grid-cols-4">
                <Field label="Bank account"><select name="bankAccountId" required className="input">{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
                <Field label="Date"><input type="date" name="date" defaultValue={isoDate(new Date())} required className="input" /></Field>
                <Field label="Reference" hint="Transfer / cheque number"><input name="reference" className="input" /></Field>
                <Field label="WHT deducted" hint={side === "revenue" ? "Withheld by the customer" : "Withheld at source"}><input name="wht" defaultValue="0" className="input text-right" /></Field>
                <Field label="Narration" className="sm:col-span-4"><input name="description" className="input" /></Field>
              </div>
            </Card>
            <Card title="Allocate" pad={false}>
              <table className="table">
                <thead><tr><th>{S.doc}</th><th>Date</th><th>Due</th><th className="text-right">Total</th><th className="text-right">Outstanding</th><th className="w-44 text-right">Allocate</th></tr></thead>
                <tbody>
                  {open.map((d) => (
                    <tr key={d.id}>
                      <td><Link className="link" href={`/app/${side}/documents/${d.id}`}>{d.number}</Link> <span className="text-xs text-slate-500">{d.description}</span></td>
                      <td>{fmtDate(d.date)}</td><td>{fmtDate(d.dueDate)}</td>
                      <td className="num">{formatMoney(toMinor(d.total))}</td><td className="num">{formatMoney(d.outstanding)}</td>
                      <td><input name={`alloc:${d.id}`} defaultValue={toDecimalString(d.outstanding)} className="input text-right" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <SubmitButton>{side === "revenue" ? "Record receipt" : "Submit payment request"}</SubmitButton>
          </form>
        )
      )}
    </>
  );
}

export async function SettlementPage({ side, id, searchParams }: { side: Side; id: string; searchParams: SearchParams }) {
  const S = SIDE[side];
  const ctx = await requireTenant();
  const s = await db.settlement.findFirst({
    where: { id, tenantId: ctx.tenant.id, kind: S.settleKind },
    include: { party: true, bankAccount: true, allocations: { include: { document: true } } },
  });
  if (!s) notFound();
  const journal = s.journalId ? await db.journalEntry.findFirst({ where: { id: s.journalId, tenantId: ctx.tenant.id } }) : null;
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  return (
    <>
      <PageHeader title={`${S.settle} ${s.number}`} subtitle={<>{s.party.name} · <StatusBadge status={s.status} /></>} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
              <div><dt className="label">Date</dt><dd>{fmtDate(s.date)}</dd></div>
              <div><dt className="label">Bank account</dt><dd>{s.bankAccount.name}</dd></div>
              <div><dt className="label">Reference</dt><dd>{s.reference ?? "—"}</dd></div>
              <div><dt className="label">Gross amount</dt><dd>{m(toMinor(s.amount))}</dd></div>
              <div><dt className="label">WHT</dt><dd>{m(toMinor(s.whtAmount))}</dd></div>
              <div><dt className="label">Ledger</dt><dd>{journal ? <Link className="link" href={`/app/journals/${journal.id}`}>{journal.number}</Link> : "—"}</dd></div>
            </dl>
            {s.description && <p className="mt-3 text-sm">{s.description}</p>}
          </Card>
          <Card title="Allocations" pad={false}>
            <table className="table">
              <thead><tr><th>{S.doc}</th><th>Description</th><th className="text-right">Allocated</th></tr></thead>
              <tbody>{s.allocations.map((a) => <tr key={a.id}><td><Link className="link" href={`/app/${side}/documents/${a.documentId}`}>{a.document.number}</Link></td><td>{a.document.description}</td><td className="num">{m(toMinor(a.amount))}</td></tr>)}</tbody>
            </table>
          </Card>
        </div>
        <div className="space-y-6">
          <ApprovalPanel ctx={ctx} docType={S.settleKind} docId={s.id} amount={toMinor(s.amount)} status={s.status} action={settlementWorkflowAction} hidden={{ id: s.id, kind: S.settleKind }} />
          {s.status === "POSTED" && <CancelPosted ctx={ctx} action={settlementWorkflowAction} hidden={{ id: s.id, kind: S.settleKind }} what={S.settle.toLowerCase()} />}
        </div>
      </div>
    </>
  );
}
