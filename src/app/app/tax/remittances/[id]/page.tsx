import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { TAX_KINDS } from "@/lib/services/tax";
import { Card, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { ApprovalPanel, ModuleOff } from "@/components/enterprise";
import { remittanceWorkflowAction } from "../../../v3-actions";

export const metadata = { title: "Tax remittance" };

export default async function Remittance({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant();
  if (!ctx.modules.has("tax")) return <ModuleOff module="tax" />;
  if (!ctx.permissions.has("tax.manage") && !ctx.permissions.has("documents.approve")) notFound();
  const r = await db.taxRemittance.findFirst({ where: { id, tenantId: ctx.tenant.id }, include: { bankAccount: true } });
  if (!r) notFound();
  const journal = r.journalId ? await db.journalEntry.findFirst({ where: { id: r.journalId, tenantId: ctx.tenant.id } }) : null;
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  const q = `from=${r.periodFrom.toISOString().slice(0, 10)}&to=${r.periodTo.toISOString().slice(0, 10)}`;
  return (
    <>
      <PageHeader title={`${TAX_KINDS[r.kind].label} remittance`} subtitle={<>{fmtDate(r.periodFrom)} – {fmtDate(r.periodTo)} · <StatusBadge status={r.status} />{journal && <> · <Link className="link" href={`/app/journals/${journal.id}`}>{journal.number}</Link></>}</>} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Details" className="lg:col-span-2">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <dt className="text-slate-500">Amount paid</dt><dd className="font-semibold">{m(toMinor(r.amount))}</dd>
            {r.kind === "VAT" && <><dt className="text-slate-500">Input VAT offset</dt><dd>{m(toMinor(r.offset))}</dd><dt className="text-slate-500">Output VAT cleared</dt><dd>{m(toMinor(r.amount) + toMinor(r.offset))}</dd></>}
            <dt className="text-slate-500">Payment date</dt><dd>{fmtDate(r.date)}</dd>
            <dt className="text-slate-500">Bank account</dt><dd>{r.bankAccount.name}</dd>
            <dt className="text-slate-500">Reference</dt><dd>{r.reference ?? "—"}</dd>
          </dl>
          <p className="mt-4 text-sm"><Link className="link" href={`/app/tax?tab=${r.kind.toLowerCase()}&${q}`}>View the schedule for this period</Link></p>
        </Card>
        <ApprovalPanel ctx={ctx} docType="TAX" docId={r.id} amount={toMinor(r.amount)} status={r.status} action={remittanceWorkflowAction} hidden={{ id: r.id }} />
      </div>
    </>
  );
}
