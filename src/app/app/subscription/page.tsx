import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { getPlatformSettings } from "@/lib/settings";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { MODULES } from "@/lib/modules";
import { Card, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { requestInvoiceAction, submitPaymentAction } from "../actions";

export const metadata = { title: "Subscription" };

export default async function Subscription({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("billing.manage");
  const sub = ctx.tenant.subscription;
  const [settings, invoices, plans, users, branches] = await Promise.all([
    getPlatformSettings(),
    db.subscriptionInvoice.findMany({ where: { tenantId: ctx.tenant.id }, include: { payments: { orderBy: { submittedAt: "desc" } } }, orderBy: { createdAt: "desc" } }),
    db.plan.findMany({ where: { isActive: true, isPublic: true, isCustom: false }, orderBy: { sortOrder: "asc" } }),
    db.user.count({ where: { tenantId: ctx.tenant.id, active: true } }),
    db.branch.count({ where: { tenantId: ctx.tenant.id, active: true } }),
  ]);
  const open = invoices.find((i) => i.status === "ISSUED");
  const pendingPayment = open?.payments.find((p) => p.status === "PENDING");

  return (
    <>
      <PageHeader title="Subscription" subtitle={ctx.access.reason} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Current plan">
          {sub ? (
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-slate-500">Plan</dt><dd className="font-semibold">{sub.plan.name}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Status</dt><dd><StatusBadge status={sub.status} /> <StatusBadge status={ctx.access.level} /></dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Billing</dt><dd>{sub.billingCycle.toLowerCase()} · {formatMoney(toMinor(sub.price), sub.plan.currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">{sub.status === "TRIAL" ? "Trial ends" : "Paid until"}</dt><dd>{fmtDate(ctx.access.expiresAt)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Grace period ends</dt><dd>{fmtDate(ctx.access.graceEndsAt)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Users</dt><dd>{users}{ctx.maxUsers !== null ? ` / ${ctx.maxUsers}` : " (unlimited)"}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Branches</dt><dd>{branches}{ctx.maxBranches !== null ? ` / ${ctx.maxBranches}` : " (unlimited)"}</dd></div>
              <div className="pt-2"><dt className="label">Included modules</dt>
                <dd className="text-xs text-slate-600">{MODULES.filter((m) => ctx.modules.has(m.key)).map((m) => m.name).join(" · ")}</dd></div>
            </dl>
          ) : <p className="text-sm">No subscription.</p>}
        </Card>

        <Card title={open ? `Outstanding invoice ${open.number}` : "Renew or change plan"} className="lg:col-span-2">
          {open ? (
            <div className="space-y-4 text-sm">
              <p>{open.description} · {fmtDate(open.periodStart)} – {fmtDate(open.periodEnd)}</p>
              <p className="text-2xl font-semibold">{formatMoney(toMinor(open.amount), open.currency)}</p>
              <div className="rounded-md bg-slate-50 p-3 whitespace-pre-line text-slate-700">{settings.paymentInstructions}</div>
              {pendingPayment ? (
                <p className="text-amber-800">Payment reference “{pendingPayment.reference}” submitted {fmtDate(pendingPayment.submittedAt)} — awaiting verification.</p>
              ) : (
                <form action={submitPaymentAction} className="grid gap-2 sm:grid-cols-3">
                  <input type="hidden" name="invoiceId" value={open.id} />
                  <select name="method" className="input"><option value="BANK_TRANSFER">Bank transfer</option><option value="PAYSTACK">Paystack</option><option value="FLUTTERWAVE">Flutterwave</option><option value="OTHER">Other</option></select>
                  <input name="reference" required placeholder="Transfer / transaction reference" className="input sm:col-span-2" />
                  <input name="note" placeholder="Note (optional)" className="input sm:col-span-2" />
                  <SubmitButton>Submit payment</SubmitButton>
                </form>
              )}
            </div>
          ) : (
            <form action={requestInvoiceAction} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                {plans.map((p) => (
                  <label key={p.id} className="card flex cursor-pointer gap-2 p-3 text-sm has-[:checked]:border-brand-600 has-[:checked]:ring-1 has-[:checked]:ring-brand-600">
                    <input type="radio" name="planId" value={p.id} defaultChecked={p.id === sub?.planId} />
                    <span><b>{p.name}</b><br />{formatMoney(toMinor(p.monthlyPrice), p.currency)}/mo · {formatMoney(toMinor(p.annualPrice), p.currency)}/yr<br /><span className="text-xs text-slate-500">{p.maxUsers ? `${p.maxUsers} users` : "Unlimited users"}</span></span>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <label><span className="label">Billing cycle</span>
                  <select name="billingCycle" defaultValue={sub?.billingCycle} className="input"><option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="ANNUAL">Annual</option></select>
                </label>
                <SubmitButton>Generate invoice</SubmitButton>
              </div>
              <p className="text-xs text-slate-500">Keeping your current plan and cycle renews at your contracted price. Changes take effect when payment is confirmed. For Enterprise terms contact {settings.supportEmail}.</p>
            </form>
          )}
        </Card>
      </div>

      <Card title="Billing history" className="mt-6" pad={false}>
        <table className="table">
          <thead><tr><th>Invoice</th><th>Description</th><th>Service period</th><th>Status</th><th className="text-right">Amount</th></tr></thead>
          <tbody>
            {invoices.map((i) => (
              <tr key={i.id}><td>{i.number}</td><td>{i.description}</td><td>{fmtDate(i.periodStart)} – {fmtDate(i.periodEnd)}</td><td><StatusBadge status={i.status} /></td><td className="num">{formatMoney(toMinor(i.amount), i.currency)}</td></tr>
            ))}
            {invoices.length === 0 && <tr><td colSpan={5} className="text-center text-slate-500">No invoices yet.</td></tr>}
          </tbody>
        </table>
      </Card>
      <p className="mt-4 text-xs text-slate-500">If a subscription lapses, your records become read-only after the grace period — they are never deleted, and you can always export them.</p>
    </>
  );
}
