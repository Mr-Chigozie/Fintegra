import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { Card, Empty, Field, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { BUDGET_STATUS, ModuleOff } from "@/components/enterprise";
import { createBudgetAction } from "../enterprise-actions";

export const metadata = { title: "Budgets" };

export default async function Budgets({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  if (!ctx.modules.has("budgets")) return <><PageHeader title="Budgets" /><ModuleOff module="budgets" /></>;
  const tid = ctx.tenant.id;
  const [budgets, years] = await Promise.all([
    db.budget.findMany({ where: { tenantId: tid }, include: { lines: true }, orderBy: [{ createdAt: "desc" }] }),
    db.fiscalYear.findMany({ where: { tenantId: tid }, orderBy: { startDate: "desc" } }),
  ]);
  const fyName = new Map(years.map((y) => [y.id, y.name]));
  const manage = ctx.permissions.has("budget.manage") && ctx.access.level === "FULL";
  return (
    <>
      <PageHeader title="Budget management" subtitle="Annual and departmental budgets. The approved budget for a year controls expenditure on supplier bills (warn or block) and drives budget-versus-actual reporting." />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card pad={false} className="lg:col-span-2">
          {budgets.length === 0 ? <Empty>No budgets yet.</Empty> : (
            <table className="table">
              <thead><tr><th>Budget</th><th>Financial year</th><th>Control</th><th>Status</th><th>Approved</th><th className="text-right">Total</th></tr></thead>
              <tbody>
                {budgets.map((b) => (
                  <tr key={b.id}>
                    <td><Link className="link" href={`/app/budgets/${b.id}`}>{b.name}</Link></td>
                    <td>{fyName.get(b.fiscalYearId)}</td><td className="text-xs">{b.control.toLowerCase()}</td>
                    <td><StatusBadge status={BUDGET_STATUS[b.status]} /></td><td>{b.approvedAt ? fmtDate(b.approvedAt) : "—"}</td>
                    <td className="num">{formatMoney(b.lines.reduce((t, l) => t + toMinor(l.amount), 0n), ctx.tenant.baseCurrency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {manage && (
          <Card title="New budget or revision">
            <form action={createBudgetAction} className="space-y-3">
              <Field label="Financial year"><select name="fiscalYearId" className="input">{years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</select></Field>
              <Field label="Name"><input name="name" placeholder="e.g. 2027 Approved Budget" required className="input" /></Field>
              <Field label="Budget control" hint="Applied when supplier bills are submitted and approved">
                <select name="control" defaultValue="WARN" className="input"><option value="NONE">None: report only</option><option value="WARN">Warn when exceeded</option><option value="BLOCK">Block when exceeded</option></select>
              </Field>
              <Field label="Copy lines from (optional)"><select name="copyFromId" className="input"><option value="" />{budgets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
              <SubmitButton>Create budget</SubmitButton>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
