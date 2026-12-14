import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { Card, Empty, Field, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { payRunAction } from "../enterprise-actions";
import { payGroupAction } from "../v3-actions";
import { EmployeeForm } from "./EmployeeForm";

export const metadata = { title: "Payroll" };

export default async function Payroll({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("payroll.manage");
  if (!ctx.modules.has("payroll")) return <><PageHeader title="Payroll" /><ModuleOff module="payroll" /></>;
  const tid = ctx.tenant.id;
  const [employees, runs, departments, groups] = await Promise.all([
    db.employee.findMany({ where: { tenantId: tid }, include: { department: true, payGroup: true }, orderBy: { staffNo: "asc" } }),
    db.payRun.findMany({ where: { tenantId: tid }, include: { payGroup: true }, orderBy: [{ period: "desc" }, { groupKey: "asc" }], take: 36 }),
    db.department.findMany({ where: { tenantId: tid, active: true }, orderBy: { code: "asc" } }),
    db.payGroup.findMany({ where: { tenantId: tid, active: true }, orderBy: { code: "asc" } }),
  ]);
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  const ro = ctx.access.level !== "FULL";
  const now = new Date();
  const thisPeriod = isoDate(now).slice(0, 7);
  const lastDay = isoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)));
  return (
    <>
      <PageHeader title="Payroll and employee financial management" subtitle="Salaries and allowances, PAYE, pension and NHF from the statutory policy, posted to the ledger by department." />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Pay runs" pad={false}>
            {runs.length === 0 ? <Empty>No pay runs yet.</Empty> : (
              <table className="table">
                <thead><tr><th>Period</th><th>Group</th><th>Pay date</th><th>Status</th><th className="text-right">Gross</th><th className="text-right">PAYE</th><th className="text-right">Net</th><th>Paid</th></tr></thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td><Link className="link" href={`/app/payroll/runs/${r.id}`}>{r.period}</Link></td><td>{r.payGroup?.name ?? "General"}</td><td>{fmtDate(r.payDate)}</td><td><StatusBadge status={r.status} /></td>
                      <td className="num">{m(toMinor(r.gross))}</td><td className="num">{m(toMinor(r.paye))}</td><td className="num">{m(toMinor(r.net))}</td><td>{r.paymentJournalId ? "Yes" : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card title={`Employees (${employees.filter((e) => e.active).length} active)`} pad={false}>
            {employees.length === 0 ? <Empty>No employees yet. Add them here or import them under Data import.</Empty> : (
              <table className="table">
                <thead><tr><th>Staff no.</th><th>Name</th><th>Department</th><th>Pay group</th><th className="text-right">Monthly gross</th></tr></thead>
                <tbody>
                  {employees.map((e) => (
                    <tr key={e.id} className={e.active ? "" : "opacity-50"}>
                      <td className="font-mono text-xs">{e.staffNo}</td><td><Link className="link" href={`/app/payroll/employees/${e.id}`}>{e.name}</Link></td><td>{e.department?.name ?? "—"}</td><td>{e.payGroup?.code ?? "General"}</td>
                      <td className="num">{m(toMinor(e.basic) + toMinor(e.housing) + toMinor(e.transport) + toMinor(e.otherAllowances))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
        {!ro && (
          <div className="space-y-6">
            <Card title="Prepare a pay run">
              <form action={payRunAction} className="space-y-3">
                <input type="hidden" name="intent" value="prepare" />
                <Field label="Period (YYYY-MM)"><input name="period" defaultValue={thisPeriod} pattern="\d{4}-\d{2}" required className="input" /></Field>
                <Field label="Pay date"><input type="date" name="payDate" defaultValue={lastDay} required className="input" /></Field>
                <Field label="Pay group"><select name="payGroupId" className="input"><option value="">General (no pay group)</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.code} {g.name}</option>)}</select></Field>
                <SubmitButton>Calculate</SubmitButton>
              </form>
              <p className="mt-2 text-xs text-slate-500">Recalculating a draft run replaces its payslips with current employee data, recurring items, loans and the run&apos;s one-off adjustments.</p>
            </Card>
            <Card title="Pay groups">
              {groups.length > 0 && <ul className="mb-3 space-y-1 text-sm">{groups.map((g) => <li key={g.id}><span className="font-mono text-xs">{g.code}</span> {g.name} <span className="text-xs text-slate-500">({employees.filter((e) => e.payGroupId === g.id && e.active).length} active)</span></li>)}</ul>}
              <form action={payGroupAction} className="flex gap-2">
                <input name="code" placeholder="Code" required className="input w-24 uppercase" />
                <input name="name" placeholder="Name, e.g. Management" required className="input" />
                <SubmitButton className="btn-secondary">Save</SubmitButton>
              </form>
              <p className="mt-2 text-xs text-slate-500">Each pay group (e.g. management, senior staff, junior staff, contract) has its own monthly pay run and approval.</p>
            </Card>
            <Card title="Add employee"><EmployeeForm departments={departments} groups={groups} /></Card>
          </div>
        )}
      </div>
    </>
  );
}
