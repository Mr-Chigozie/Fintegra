import Link from "next/link";
import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { Card, Flash, PageHeader, StatusBadge, fmtDate, fmtDateTime, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { billingAction } from "../actions";

export const metadata = { title: "Payments" };

export default async function Payments({ searchParams }: { searchParams: SearchParams }) {
  const admin = await requirePlatformUser();
  const billing = admin.role !== "SUPPORT";
  const [pending, outstanding, recent] = await Promise.all([
    db.subscriptionPayment.findMany({ where: { status: "PENDING" }, include: { invoice: { include: { tenant: true } } }, orderBy: { submittedAt: "asc" } }),
    db.subscriptionInvoice.findMany({ where: { status: "ISSUED" }, include: { tenant: true }, orderBy: { dueDate: "asc" } }),
    db.subscriptionPayment.findMany({ where: { status: { not: "PENDING" } }, include: { invoice: { include: { tenant: true } }, confirmedBy: true }, orderBy: { confirmedAt: "desc" }, take: 30 }),
  ]);
  return (
    <>
      <PageHeader title="Payments" subtitle="Verify customer payment references against your bank statement before confirming." />
      <Flash searchParams={searchParams} />
      <Card title={`Awaiting verification (${pending.length})`} pad={false} className="mb-6">
        <table className="table">
          <thead><tr><th>Submitted</th><th>Company</th><th>Invoice</th><th>Method</th><th>Reference</th><th className="text-right">Amount</th><th /></tr></thead>
          <tbody>
            {pending.length === 0 && <tr><td colSpan={7} className="text-center text-slate-500">Nothing to verify.</td></tr>}
            {pending.map((p) => (
              <tr key={p.id}>
                <td>{fmtDateTime(p.submittedAt)}</td>
                <td><Link className="link" href={`/admin/tenants/${p.invoice.tenantId}`}>{p.invoice.tenant.name}</Link></td>
                <td>{p.invoice.number}</td><td>{p.method}</td>
                <td className="font-mono text-xs">{p.reference}{p.note && <div className="font-sans text-slate-500">{p.note}</div>}</td>
                <td className="num">{formatMoney(toMinor(p.amount), p.invoice.currency)}</td>
                <td>
                  {billing && (
                    <div className="flex flex-wrap gap-1">
                      <form action={billingAction}><input type="hidden" name="intent" value="confirm" /><input type="hidden" name="paymentId" value={p.id} />
                        <SubmitButton className="btn-primary btn-sm" confirm="Confirm this payment has been received?">Confirm</SubmitButton></form>
                      <form action={billingAction} className="flex gap-1"><input type="hidden" name="intent" value="reject" /><input type="hidden" name="paymentId" value={p.id} />
                        <input name="reason" placeholder="Reason" required className="input py-1 text-xs" /><SubmitButton className="btn-secondary btn-sm">Reject</SubmitButton></form>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title={`Outstanding invoices (${outstanding.length})`} pad={false} className="mb-6">
        <table className="table">
          <thead><tr><th>Invoice</th><th>Company</th><th>Due</th><th className="text-right">Amount</th></tr></thead>
          <tbody>
            {outstanding.map((i) => (
              <tr key={i.id}><td>{i.number}</td><td><Link className="link" href={`/admin/tenants/${i.tenantId}`}>{i.tenant.name}</Link></td><td>{fmtDate(i.dueDate)}</td><td className="num">{formatMoney(toMinor(i.amount), i.currency)}</td></tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Recently processed" pad={false}>
        <table className="table">
          <thead><tr><th>When</th><th>Company</th><th>Invoice</th><th>Reference</th><th>Status</th><th>By</th><th className="text-right">Amount</th></tr></thead>
          <tbody>
            {recent.map((p) => (
              <tr key={p.id}><td>{fmtDateTime(p.confirmedAt)}</td><td>{p.invoice.tenant.name}</td><td>{p.invoice.number}</td><td className="font-mono text-xs">{p.reference}</td><td><StatusBadge status={p.status} /></td><td>{p.confirmedBy?.name ?? "—"}</td><td className="num">{formatMoney(toMinor(p.amount), p.invoice.currency)}</td></tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
