import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { Badge, Card, Empty, Field, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { EmployeeForm } from "../../EmployeeForm";
import { employeeItemAction } from "../../../v3-actions";

export const metadata = { title: "Employee" };

const KIND: Record<string, string> = { EARNING: "Allowance / earning", DEDUCTION: "Deduction", LOAN: "Staff loan" };

export default async function EmployeePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant("payroll.manage");
  if (!ctx.modules.has("payroll")) return <ModuleOff module="payroll" />;
  const tid = ctx.tenant.id;
  const [e, departments, groups, items, accounts, banks] = await Promise.all([
    db.employee.findFirst({ where: { id, tenantId: tid } }),
    db.department.findMany({ where: { tenantId: tid, active: true }, orderBy: { code: "asc" } }),
    db.payGroup.findMany({ where: { tenantId: tid, active: true }, orderBy: { code: "asc" } }),
    db.employeeDeduction.findMany({ where: { tenantId: tid, employeeId: id }, include: { account: true }, orderBy: [{ active: "desc" }, { createdAt: "desc" }] }),
    db.account.findMany({ where: { tenantId: tid, isActive: true, isPostable: true, type: { in: ["ASSET", "LIABILITY", "EXPENSE"] } }, orderBy: { code: "asc" } }),
    db.bankAccount.findMany({ where: { tenantId: tid, active: true } }),
  ]);
  if (!e) notFound();
  const m = (v: { toString(): string }) => formatMoney(toMinor(v), ctx.tenant.baseCurrency);
  const full = ctx.access.level === "FULL";
  const period = isoDate(new Date()).slice(0, 7);
  return (
    <>
      <PageHeader title={e.name} subtitle={e.staffNo} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Employee"><EmployeeForm departments={departments} groups={groups} e={e} /></Card>
        <div className="space-y-6">
          <Card title="Recurring pay items and loans" pad={false}>
            {items.length === 0 ? <Empty>No allowances, deductions or loans.</Empty> : (
              <table className="table">
                <thead><tr><th>Item</th><th>Periods</th><th className="text-right">Monthly</th><th className="text-right">Loan balance</th><th /></tr></thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.id} className={i.active ? "" : "opacity-50"}>
                      <td><Badge color={i.kind === "LOAN" ? "amber" : i.kind === "EARNING" ? "green" : "slate"}>{KIND[i.kind]}</Badge> {i.description}<div className="text-xs text-slate-500">{i.account.code} {i.account.name}{i.kind === "EARNING" ? ` · ${i.taxable ? "taxable" : "non-taxable"}${i.pensionable ? ", pensionable" : ""}` : ""}</div></td>
                      <td className="text-xs">{i.startPeriod} → {i.endPeriod ?? "open"}</td>
                      <td className="num">{m(i.amount)}</td>
                      <td className="num">{i.kind === "LOAN" ? `${m(i.balance)} of ${m(i.principal)}` : ""}</td>
                      <td className="text-right">{i.active && full && (
                        <form action={employeeItemAction}><input type="hidden" name="intent" value="stop" /><input type="hidden" name="id" value={i.id} /><input type="hidden" name="employeeId" value={e.id} /><SubmitButton className="link text-xs" confirm="Stop this item from the next pay run?">Stop</SubmitButton></form>
                      )}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {full && (
            <Card title="Add a pay item or staff loan">
              <form action={employeeItemAction} className="space-y-3">
                <input type="hidden" name="employeeId" value={e.id} />
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Type"><select name="kind" className="input"><option value="EARNING">Allowance / earning</option><option value="DEDUCTION">Deduction (after tax)</option><option value="LOAN">Staff loan</option></select></Field>
                  <Field label="Description"><input name="description" required className="input" placeholder="e.g. Utility allowance" /></Field>
                  <Field label="Monthly amount / instalment"><input name="amount" required className="input text-right" /></Field>
                  <Field label="Loan principal" hint="Loans only"><input name="principal" className="input text-right" /></Field>
                  <Field label="From period"><input name="startPeriod" defaultValue={period} pattern="\d{4}-\d{2}" required className="input" /></Field>
                  <Field label="To period" hint="Blank = until stopped"><input name="endPeriod" pattern="\d{4}-\d{2}" className="input" /></Field>
                </div>
                <Field label="Ledger account" hint="Earnings: expense · deductions: payable · loans: staff loans receivable. Blank uses the account mapping.">
                  <select name="accountId" className="input"><option value="">(from account mapping)</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
                </Field>
                <div className="flex gap-4 text-sm">
                  <label className="flex items-center gap-2"><input type="checkbox" name="taxable" defaultChecked /> Taxable (earnings)</label>
                  <label className="flex items-center gap-2"><input type="checkbox" name="pensionable" /> Pensionable (earnings)</label>
                </div>
                {ctx.permissions.has("treasury.manage") && banks.length > 0 && (
                  <div className="grid grid-cols-2 gap-2 rounded-md bg-slate-50 p-2">
                    <Field label="Pay the loan out from" hint="Optional: posts Dr staff loans, Cr bank"><select name="disburseFromBankId" className="input"><option value="">Already paid / not now</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
                    <Field label="Payout date"><input type="date" name="disburseDate" defaultValue={isoDate(new Date())} className="input" /></Field>
                  </div>
                )}
                <SubmitButton>Add</SubmitButton>
              </form>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
