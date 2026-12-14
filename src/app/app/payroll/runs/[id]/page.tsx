import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { Card, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { PrintButton, SubmitButton } from "@/components/client";
import { ApprovalPanel, ModuleOff } from "@/components/enterprise";
import { payRunAction } from "../../../enterprise-actions";
import { adjustmentAction, emailPayslipsAction } from "../../../v3-actions";
import { mailConfigured } from "@/lib/mail";

export const metadata = { title: "Pay run" };

export default async function PayRunPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant();
  if (!ctx.modules.has("payroll")) return <ModuleOff module="payroll" />;
  if (!ctx.permissions.has("payroll.manage") && !ctx.permissions.has("documents.approve")) notFound();
  const run = await db.payRun.findFirst({ where: { id, tenantId: ctx.tenant.id }, include: { payGroup: true, adjustments: { include: { employee: true }, orderBy: { createdAt: "asc" } }, payslips: { include: { employee: { include: { department: true } } }, orderBy: { employee: { staffNo: "asc" } } } } });
  if (!run) notFound();
  const [journal, payJournal, banks] = await Promise.all([
    run.journalId ? db.journalEntry.findFirst({ where: { id: run.journalId, tenantId: ctx.tenant.id } }) : null,
    run.paymentJournalId ? db.journalEntry.findFirst({ where: { id: run.paymentJournalId, tenantId: ctx.tenant.id } }) : null,
    db.bankAccount.findMany({ where: { tenantId: ctx.tenant.id, active: true } }),
  ]);
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  const f = (v: { toString(): string }) => formatMoney(toMinor(v));
  const full = ctx.access.level === "FULL";
  const canManage = ctx.permissions.has("payroll.manage") && full;
  return (
    <>
      <PageHeader title={`Pay run ${run.period}${run.payGroup ? ` · ${run.payGroup.name}` : ""}`} subtitle={<>Pay date {fmtDate(run.payDate)} · <StatusBadge status={run.status} />{journal && <> · <Link className="link" href={`/app/journals/${journal.id}`}>{journal.number}</Link></>}{payJournal && <> · paid <Link className="link" href={`/app/journals/${payJournal.id}`}>{payJournal.number}</Link></>}</>}
        actions={<>
          {run.status === "DRAFT" && canManage && <>
            <form action={payRunAction}><input type="hidden" name="intent" value="prepare" /><input type="hidden" name="period" value={run.period} /><input type="hidden" name="payDate" value={isoDate(run.payDate)} /><input type="hidden" name="payGroupId" value={run.payGroupId ?? ""} /><SubmitButton className="btn-secondary">Recalculate</SubmitButton></form>
            <form action={payRunAction}><input type="hidden" name="intent" value="submit" /><input type="hidden" name="id" value={run.id} /><SubmitButton>Submit</SubmitButton></form>
          </>}
          <a href={`/app/payroll/runs/${run.id}/payslips`} className="btn-secondary">All payslips (PDF)</a>
          <PrintButton />
        </>} />
      <Flash searchParams={searchParams} />
      <div className="mb-6 grid gap-4 sm:grid-cols-4 lg:grid-cols-7">
        {([["Gross", run.gross], ["PAYE", run.paye], ["Pension (employee)", run.pensionEmployee], ["Pension (employer)", run.pensionEmployer], ["NHF", run.nhf], ["Loans & deductions", run.otherDeductions], ["Net pay", run.net]] as const).map(([l, v]) => (
          <div key={l} className="card p-3"><div className="text-xs uppercase text-slate-500">{l}</div><div className="font-semibold tabular-nums">{m(toMinor(v))}</div></div>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Payslips" pad={false} className="lg:col-span-2">
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Staff</th><th>Dept</th><th className="text-right">Gross</th><th className="text-right">Pension</th><th className="text-right">NHF</th><th className="text-right">PAYE</th><th className="text-right">Other ded.</th><th className="text-right">Net</th><th /></tr></thead>
              <tbody>
                {run.payslips.map((s) => (
                  <tr key={s.id}><td>{s.employee.staffNo} {s.employee.name}</td><td>{s.employee.department?.code ?? ""}</td>
                    <td className="num">{f(s.gross)}</td><td className="num">{f(s.pensionEmployee)}</td><td className="num">{f(s.nhf)}</td><td className="num">{f(s.paye)}</td><td className="num">{f(s.otherDeductions)}</td><td className="num font-medium">{f(s.net)}</td>
                    <td className="text-right text-xs"><a className="link" href={`/app/payroll/runs/${run.id}/payslips?employee=${s.employeeId}`}>Payslip</a>{s.emailedAt ? " ✓" : ""}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <div className="space-y-6">
          <ApprovalPanel ctx={ctx} docType="PAYROLL" docId={run.id} amount={toMinor(run.gross)} status={run.status} action={payRunAction} hidden={{ id: run.id }} />
          {run.status === "POSTED" && !run.paymentJournalId && ctx.permissions.has("treasury.manage") && full && (
            <Card title="Pay net salaries">
              {banks.length === 0 ? <p className="text-sm text-slate-500">Add a bank account under Treasury first.</p> : (
                <form action={payRunAction} className="space-y-2">
                  <input type="hidden" name="intent" value="pay" /><input type="hidden" name="id" value={run.id} />
                  <select name="bankAccountId" className="input">{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
                  <input type="date" name="date" defaultValue={isoDate(run.payDate)} className="input" />
                  <SubmitButton>Post payment of {m(toMinor(run.net))}</SubmitButton>
                </form>
              )}
            </Card>
          )}
          {run.status === "DRAFT" && canManage && (
            <Card title="Arrears, bonuses and one-off deductions">
              {run.adjustments.length > 0 && (
                <ul className="mb-3 space-y-1 text-sm">
                  {run.adjustments.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-2">
                      <span><span className="text-xs text-slate-500">{a.employee.staffNo}</span> {a.kind.toLowerCase()}: {a.description} · {f(a.amount)}</span>
                      <form action={adjustmentAction}><input type="hidden" name="intent" value="remove" /><input type="hidden" name="id" value={a.id} /><input type="hidden" name="runId" value={run.id} /><SubmitButton className="link text-xs">Remove</SubmitButton></form>
                    </li>
                  ))}
                </ul>
              )}
              <form action={adjustmentAction} className="space-y-2">
                <input type="hidden" name="runId" value={run.id} />
                <select name="employeeId" className="input" required>{run.payslips.map((s) => <option key={s.employeeId} value={s.employeeId}>{s.employee.staffNo} {s.employee.name}</option>)}</select>
                <div className="grid grid-cols-2 gap-2">
                  <select name="kind" className="input"><option value="ARREARS">Arrears</option><option value="BONUS">Bonus</option><option value="DEDUCTION">One-off deduction</option></select>
                  <input name="amount" placeholder="Amount" required className="input text-right" />
                </div>
                <input name="description" placeholder="Description, e.g. Jan–Mar salary arrears" required className="input" />
                <div className="flex gap-3 text-xs">
                  <label className="flex items-center gap-1"><input type="checkbox" name="taxable" defaultChecked /> Taxable</label>
                  <label className="flex items-center gap-1"><input type="checkbox" name="pensionable" /> Pensionable (arrears of basic, housing, transport)</label>
                </div>
                <SubmitButton className="btn-secondary">Add and recalculate</SubmitButton>
              </form>
              <p className="mt-2 text-xs text-slate-500">One-off earnings are taxed at the employee&apos;s marginal rate in this month instead of being annualised.</p>
            </Card>
          )}
          {run.status === "POSTED" && canManage && (
            <Card title="Payslips by email">
              <form action={emailPayslipsAction}><input type="hidden" name="runId" value={run.id} /><SubmitButton className="btn-secondary">Email PDF payslips to employees</SubmitButton></form>
              {!mailConfigured() && <p className="mt-2 text-xs text-amber-700">Email is not configured on this server (SMTP_URL, MAIL_FROM). Download the PDFs instead.</p>}
            </Card>
          )}
          <Card title="How this run posts">
            <p className="text-xs text-slate-600">Dr salaries and employer pension by department · Cr PAYE, pension and NHF payables, and net salaries payable. Accounts follow Configuration → Account mappings; rates follow the payroll policy.</p>
          </Card>
        </div>
      </div>
    </>
  );
}
