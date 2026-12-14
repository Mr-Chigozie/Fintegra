import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { accessFor } from "@/lib/subscription";
import { MODULES } from "@/lib/modules";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { Card, Field, Flash, PageHeader, StatusBadge, fmtDate, fmtDateTime, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { billingAction, tenantStatusAction, updateSubscriptionAction } from "../../actions";

export const metadata = { title: "Company" };

export default async function TenantDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const admin = await requirePlatformUser();
  const { id } = await params;
  // Only metadata and usage counts — never ledger contents
  const t = await db.tenant.findUnique({
    where: { id },
    include: {
      subscription: { include: { plan: true } },
      subInvoices: { include: { payments: true }, orderBy: { createdAt: "desc" } },
      _count: { select: { users: true, journals: true, accounts: true, branches: true } },
    },
  });
  if (!t) notFound();
  const plans = await db.plan.findMany({
    where: { OR: [{ isActive: true }, ...(t.subscription ? [{ id: t.subscription.planId }] : [])] },
    orderBy: { sortOrder: "asc" },
  });
  const s = t.subscription;
  const a = accessFor(s, t.status);
  const billing = admin.role === "SUPER_ADMIN" || admin.role === "BILLING";
  const canManageLicense = admin.role === "SUPER_ADMIN";
  const back = `/admin/tenants/${t.id}`;

  return (
    <>
      <PageHeader title={t.name} subtitle={<>Code <span className="font-mono">{t.slug}</span> · created {fmtDate(t.createdAt)} · <StatusBadge status={t.status} /> · access <StatusBadge status={a.level} /></>}
        actions={admin.role === "SUPER_ADMIN" ? (
          <form action={tenantStatusAction} className="flex gap-2">
            <input type="hidden" name="tenantId" value={t.id} />
            {t.status === "ACTIVE" ? (
              <><input name="reason" placeholder="Reason for suspension" required className="input w-56" />
                <SubmitButton name="status" value="SUSPENDED" className="btn-danger" confirm="Suspend this company? Users will be locked out; data is retained.">Suspend</SubmitButton></>
            ) : <SubmitButton name="status" value="ACTIVE" className="btn-primary">Reactivate</SubmitButton>}
          </form>
        ) : null}
      />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Company">
          <dl className="space-y-1.5 text-sm">
            {[["Legal name", t.legalName], ["RC number", t.rcNumber], ["TIN", t.tin], ["Business type", t.businessType], ["Framework", t.reportingFramework], ["Currency", t.baseCurrency], ["Email", t.email], ["Phone", t.phone]].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4"><dt className="text-slate-500">{k}</dt><dd className="text-right">{v || "—"}</dd></div>
            ))}
          </dl>
          <div className="mt-4 border-t pt-3 text-sm">
            <div className="label">Usage</div>
            <div>{t._count.users} users · {t._count.journals} journals · {t._count.accounts} accounts · {t._count.branches} branches</div>
          </div>
          <p className="mt-4 text-xs text-slate-500">Platform staff cannot view or change this company’s accounting records.</p>
        </Card>

        <Card title="Company licence & subscription" className="lg:col-span-2">
          {s && (
            <form action={updateSubscriptionAction}>
              <input type="hidden" name="tenantId" value={t.id} />
              <fieldset disabled={!canManageLicense} className="grid gap-4 sm:grid-cols-3">
                <Field label="Plan"><select name="planId" defaultValue={s.planId} className="input">{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                <Field label="Billing cycle"><select name="billingCycle" defaultValue={s.billingCycle} className="input"><option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="ANNUAL">Annual</option></select></Field>
                <Field label="Status"><select name="status" defaultValue={s.status} className="input">{["TRIAL", "ACTIVE", "PAST_DUE", "SUSPENDED", "CANCELLED"].map((x) => <option key={x}>{x}</option>)}</select></Field>
                <Field label={`Contract price per cycle (${s.plan.currency})`}><input name="price" defaultValue={s.price.toString()} className="input" /></Field>
                <Field label="Discount %"><input name="discountPct" defaultValue={s.discountPct.toString()} className="input" /></Field>
                <Field label="Grace period (days)"><input name="graceDays" type="number" min={0} defaultValue={s.graceDays} className="input" /></Field>
                <Field label="Trial ends"><input name="trialEndsAt" type="date" defaultValue={s.trialEndsAt ? isoDate(s.trialEndsAt) : ""} className="input" /></Field>
                <Field label="Paid until"><input name="currentPeriodEnd" type="date" required defaultValue={isoDate(s.currentPeriodEnd)} className="input" /></Field>
                <Field label="User limit override" hint={`Plan: ${s.plan.maxUsers ?? "unlimited"}`}><input name="maxUsersOverride" type="number" min={0} defaultValue={s.maxUsersOverride ?? ""} className="input" /></Field>
                <Field label="Branch limit override" hint={`Plan: ${s.plan.maxBranches ?? "unlimited"}`}><input name="maxBranchesOverride" type="number" min={0} defaultValue={s.maxBranchesOverride ?? ""} className="input" /></Field>
                <div className="sm:col-span-3">
                  <span className="label">Modules (plan modules are ticked and fixed; tick extras to grant them to this company)</span>
                  <div className="grid gap-1 sm:grid-cols-3">
                    {MODULES.map((m) => {
                      const inPlan = s.plan.modules.includes(m.key);
                      return (
                        <label key={m.key} className="flex items-center gap-2 text-sm">
                          <input type="checkbox" name={`mod:${m.key}`} defaultChecked={inPlan || s.extraModules.includes(m.key)} disabled={inPlan} /> {m.name}
                        </label>
                      );
                    })}
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoRenew" defaultChecked={s.autoRenew} /> Auto-renew (issue renewal invoices)</label>
                <Field label="Internal notes" className="sm:col-span-3"><textarea name="notes" defaultValue={s.notes ?? ""} rows={2} className="input" /></Field>
                {canManageLicense && <div><SubmitButton>Save licence & subscription</SubmitButton></div>}
              </fieldset>
              {!canManageLicense && <p className="mt-3 text-xs text-slate-500">Only a super admin can change plan, status, licence limits or module entitlements. Billing staff can process invoices and payments.</p>}
            </form>
          )}
        </Card>
      </div>

      <Card title="Invoices & payments" className="mt-6" pad={false}
        actions={billing ? <form action={billingAction}><input type="hidden" name="intent" value="issue" /><input type="hidden" name="tenantId" value={t.id} /><input type="hidden" name="back" value={back} /><SubmitButton className="btn-secondary btn-sm">Issue renewal invoice</SubmitButton></form> : null}>
        <table className="table">
          <thead><tr><th>Invoice</th><th>Description</th><th>Period</th><th>Status</th><th className="text-right">Amount</th><th>Payments</th><th /></tr></thead>
          <tbody>
            {t.subInvoices.length === 0 && <tr><td colSpan={7} className="text-center text-slate-500">No invoices.</td></tr>}
            {t.subInvoices.map((i) => (
              <tr key={i.id}>
                <td className="whitespace-nowrap">{i.number}</td>
                <td>{i.description}</td>
                <td className="whitespace-nowrap">{fmtDate(i.periodStart)} – {fmtDate(i.periodEnd)}</td>
                <td><StatusBadge status={i.status} /></td>
                <td className="num">{formatMoney(toMinor(i.amount), i.currency)}</td>
                <td className="text-xs">{i.payments.map((p) => <div key={p.id}>{p.method} “{p.reference}” <StatusBadge status={p.status} /> {fmtDateTime(p.confirmedAt ?? p.submittedAt)}</div>)}</td>
                <td>
                  {billing && i.status === "ISSUED" && (
                    <div className="flex flex-col gap-1">
                      <form action={billingAction} className="flex gap-1">
                        <input type="hidden" name="intent" value="record" /><input type="hidden" name="invoiceId" value={i.id} /><input type="hidden" name="back" value={back} />
                        <input name="reference" placeholder="Bank ref" className="input py-1 text-xs" required />
                        <SubmitButton className="btn-primary btn-sm" confirm="Record this invoice as paid and extend the subscription?">Mark paid</SubmitButton>
                      </form>
                      <form action={billingAction}>
                        <input type="hidden" name="intent" value="void" /><input type="hidden" name="invoiceId" value={i.id} /><input type="hidden" name="back" value={back} />
                        <SubmitButton className="btn-ghost btn-sm" confirm="Void this invoice?">Void</SubmitButton>
                      </form>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
