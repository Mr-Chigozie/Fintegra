import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { getPolicy } from "@/lib/policies";
import { LINE_ROWS } from "@/lib/forms";
import { Card, Field, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ApprovalPanel, CancelPosted, ModuleOff } from "@/components/enterprise";
import { documentWorkflowAction, saveDocumentAction } from "../enterprise-actions";
import { SIDE, type Side } from "./PartyModule";

type Doc = NonNullable<Awaited<ReturnType<typeof loadDoc>>>;
const loadDoc = (tenantId: string, id: string) =>
  db.partyDocument.findFirst({ where: { id, tenantId }, include: { party: true, lines: { orderBy: { lineNo: "asc" }, include: { account: true, department: true } }, allocations: { include: { settlement: true } } } });

async function DocumentForm({ side, doc }: { side: Side; doc?: Doc }) {
  const S = SIDE[side];
  const ctx = await requireTenant();
  const tid = ctx.tenant.id;
  const [parties, accounts, departments, policy] = await Promise.all([
    db.party.findMany({ where: { tenantId: tid, kind: S.partyKind, active: true }, orderBy: { name: "asc" } }),
    db.account.findMany({ where: { tenantId: tid, isActive: true, isPostable: true, type: side === "revenue" ? "INCOME" : { in: ["EXPENSE", "ASSET"] } }, orderBy: { code: "asc" } }),
    db.department.findMany({ where: { tenantId: tid, active: true }, orderBy: { code: "asc" } }),
    getPolicy(tid, "documents"),
  ]);
  const today = isoDate(new Date());
  const vatDefault = String(policy.vatRateBp / 100);
  if (!parties.length) return <Card><p className="text-sm">Add a {S.party.toLowerCase()} first: <Link className="link" href={`/app/${side}?view=parties`}>{S.parties}</Link>.</p></Card>;
  return (
    <form action={saveDocumentAction} className="space-y-6">
      <input type="hidden" name="kind" value={S.docKind} />
      {doc && <input type="hidden" name="id" value={doc.id} />}
      <Card>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={S.party}>
            <select name="partyId" defaultValue={doc?.partyId} required className="input">
              <option value="">Select…</option>
              {parties.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
            </select>
          </Field>
          <Field label="Date"><input type="date" name="date" defaultValue={doc ? isoDate(doc.date) : today} required className="input" /></Field>
          <Field label="Due date" hint="Blank = party's payment terms"><input type="date" name="dueDate" defaultValue={doc ? isoDate(doc.dueDate) : ""} className="input" /></Field>
          <Field label="Description" className="sm:col-span-2"><input name="description" defaultValue={doc?.description} required className="input" /></Field>
          <Field label={side === "revenue" ? "Reference (e.g. billing period)" : "Supplier invoice no. / PO"}><input name="reference" defaultValue={doc?.reference ?? ""} className="input" /></Field>
        </div>
      </Card>
      <Card title="Lines" pad={false}>
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Account</th><th>Department</th><th>Description</th><th className="w-24">Qty</th><th className="w-36">Unit price</th><th className="w-20">VAT %</th></tr></thead>
            <tbody>
              {Array.from({ length: LINE_ROWS }, (_, i) => {
                const l = doc?.lines[i];
                return (
                  <tr key={i}>
                    <td><select name={`l${i}.accountId`} defaultValue={l?.accountId ?? ""} className="input min-w-48"><option value="" />{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></td>
                    <td><select name={`l${i}.departmentId`} defaultValue={l?.departmentId ?? ""} className="input min-w-32"><option value="" />{departments.map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select></td>
                    <td><input name={`l${i}.description`} defaultValue={l?.description ?? ""} className="input min-w-48" /></td>
                    <td><input name={`l${i}.quantity`} defaultValue={l ? Number(l.quantity).toString() : "1"} className="input text-right" /></td>
                    <td><input name={`l${i}.unitPrice`} defaultValue={l ? l.unitPrice.toString() : ""} className="input text-right" inputMode="decimal" /></td>
                    <td><input name={`l${i}.vat`} defaultValue={l ? String(l.taxRateBp / 100) : vatDefault} className="input text-right" /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="flex gap-2">
        <SubmitButton name="intent" value="save" className="btn-secondary">Save draft</SubmitButton>
        <SubmitButton name="intent" value="submit">Save and submit</SubmitButton>
      </div>
      <p className="text-xs text-slate-500">
        Submitting {side === "expenditure" ? "checks the approved budget, then " : ""}routes the {S.doc.toLowerCase()} through the approval matrix, or posts it straight to the ledger when no approval rule applies.
      </p>
    </form>
  );
}

export async function NewDocumentPage({ side, searchParams }: { side: Side; searchParams: SearchParams }) {
  const S = SIDE[side];
  const ctx = await requireTenant(S.perm);
  if (!ctx.modules.has(S.module)) return <ModuleOff module={S.module} />;
  return (
    <>
      <PageHeader title={`New ${S.doc.toLowerCase()}`} />
      <Flash searchParams={searchParams} />
      <DocumentForm side={side} />
    </>
  );
}

export async function DocumentPage({ side, id, searchParams }: { side: Side; id: string; searchParams: SearchParams }) {
  const S = SIDE[side];
  const ctx = await requireTenant();
  const doc = await loadDoc(ctx.tenant.id, id);
  if (!doc || doc.kind !== S.docKind) notFound();
  const cur = ctx.tenant.baseCurrency;
  const m = (v: bigint) => formatMoney(v, cur);
  const manage = ctx.permissions.has(S.perm) && ctx.access.level === "FULL";
  const journal = doc.journalId ? await db.journalEntry.findFirst({ where: { id: doc.journalId, tenantId: ctx.tenant.id } }) : null;
  const outstanding = toMinor(doc.total) - toMinor(doc.amountPaid);

  if (doc.status === "DRAFT" && manage) {
    return (
      <>
        <PageHeader title={`${S.doc} ${doc.number}`} subtitle={<>Draft · <StatusBadge status={doc.status} /></>} actions={
          <form action={documentWorkflowAction}><input type="hidden" name="id" value={doc.id} /><input type="hidden" name="kind" value={S.docKind} /><SubmitButton name="intent" value="void" className="btn-ghost" confirm="Void this draft?">Void draft</SubmitButton></form>
        } />
        <Flash searchParams={searchParams} />
        <DocumentForm side={side} doc={doc} />
        <div className="mt-6 max-w-xl">
          <ApprovalPanel ctx={ctx} docType={S.docKind} docId={doc.id} amount={toMinor(doc.total)} status={doc.status} action={documentWorkflowAction} hidden={{ id: doc.id, kind: S.docKind }} />
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={`${S.doc} ${doc.number}`}
        subtitle={<>{doc.party.name} · <StatusBadge status={doc.status} /></>}
        actions={doc.status === "POSTED" && manage ? <Link href={`/app/${side}/settlements/new?party=${doc.partyId}`} className="btn-primary">Record {S.settle.toLowerCase()}</Link> : null}
      />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div><dt className="label">Date</dt><dd>{fmtDate(doc.date)}</dd></div>
              <div><dt className="label">Due</dt><dd>{fmtDate(doc.dueDate)}</dd></div>
              <div><dt className="label">Reference</dt><dd>{doc.reference ?? "—"}</dd></div>
              <div><dt className="label">Ledger</dt><dd>{journal ? <Link className="link" href={`/app/journals/${journal.id}`}>{journal.number}</Link> : "—"}</dd></div>
            </dl>
            <p className="mt-4 text-sm">{doc.description}</p>
          </Card>
          <Card pad={false}>
            <table className="table">
              <thead><tr><th>Account</th><th>Dept</th><th>Description</th><th className="text-right">Qty</th><th className="text-right">Unit price</th><th className="text-right">VAT</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {doc.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap">{l.account.code} {l.account.name}</td><td>{l.department?.code ?? ""}</td><td>{l.description}</td>
                    <td className="num">{Number(l.quantity)}</td><td className="num">{formatMoney(toMinor(l.unitPrice))}</td>
                    <td className="num">{formatMoney(toMinor(l.taxAmount), undefined, { blankZero: true })}</td><td className="num">{formatMoney(toMinor(l.amount))}</td>
                  </tr>
                ))}
                <tr><td colSpan={6} className="text-right text-slate-500">Subtotal</td><td className="num">{m(toMinor(doc.subtotal))}</td></tr>
                <tr><td colSpan={6} className="text-right text-slate-500">VAT</td><td className="num">{m(toMinor(doc.taxAmount))}</td></tr>
                <tr className="font-semibold"><td colSpan={6} className="text-right">Total</td><td className="num">{m(toMinor(doc.total))}</td></tr>
                {doc.status !== "PENDING_APPROVAL" && <tr><td colSpan={6} className="text-right text-slate-500">Outstanding</td><td className="num">{m(outstanding)}</td></tr>}
              </tbody>
            </table>
          </Card>
        </div>
        <div className="space-y-6">
          <ApprovalPanel ctx={ctx} docType={S.docKind} docId={doc.id} amount={toMinor(doc.total)} status={doc.status} action={documentWorkflowAction} hidden={{ id: doc.id, kind: S.docKind }} />
          {doc.status === "POSTED" && toMinor(doc.amountPaid) === 0n && <CancelPosted ctx={ctx} action={documentWorkflowAction} hidden={{ id: doc.id, kind: S.docKind }} what={S.doc.toLowerCase()} />}
          {doc.allocations.length > 0 && (
            <Card title={S.settles}>
              <ul className="space-y-1 text-sm">
                {doc.allocations.map((a) => (
                  <li key={a.id} className="flex justify-between"><Link className="link" href={`/app/${side}/settlements/${a.settlementId}`}>{a.settlement.number}</Link><span>{m(toMinor(a.amount))} · {a.settlement.status.toLowerCase().replace("_", " ")}</span></li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
