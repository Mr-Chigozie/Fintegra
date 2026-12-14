import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { reportRange } from "@/lib/reports";
import { isoDate } from "@/lib/services/ledger";
import { SCHEDULES, scheduleTable, TAX_KINDS, type ScheduleKey } from "@/lib/services/tax";
import { Card, Empty, Field, Flash, PageHeader, StatusBadge, fmtDate, sp, type SearchParams } from "@/components/ui";
import { PrintButton, SubmitButton } from "@/components/client";
import { ModuleOff, Tabs } from "@/components/enterprise";
import { ExportLinks, RangeForm, ReportTableView } from "@/components/report-table";
import { createRemittanceAction } from "../v3-actions";

export const metadata = { title: "Tax management" };

const TABS: [string, string][] = [["vat", "VAT"], ["wht", "WHT"], ["paye", "PAYE"], ["pension", "Pension"], ["nhf", "NHF"], ["remit", "Remittances"]];

export default async function Tax({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("tax.manage");
  if (!ctx.modules.has("tax")) return <><PageHeader title="Tax management" /><ModuleOff module="tax" /></>;
  const q = await searchParams;
  const tab = TABS.some(([k]) => k === sp(q.tab)) ? sp(q.tab) : "vat";
  // Default to the previous calendar month, the usual filing period
  const now = new Date();
  const defFrom = isoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
  const defTo = isoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)));
  const range = reportRange({ from: sp(q.from) || defFrom, to: sp(q.to) || defTo }, ctx.tenant.fyStartMonth);
  const tabs = TABS.map(([k, l]) => [`/app/tax?tab=${k}&from=${range.fromStr}&to=${range.toStr}`, l] as [string, string]);
  const current = tabs.find(([h]) => h.includes(`tab=${tab}&`))![0];
  return (
    <>
      <PageHeader title="Tax management" subtitle="Return and remittance schedules built from posted invoices, bills, payments and payroll, reconciled to the tax control accounts."
        actions={tab !== "remit" ? <><ExportLinks ctx={ctx} query={`report=tax-${tab}&from=${range.fromStr}&to=${range.toStr}`} /><PrintButton /></> : undefined} />
      <Flash searchParams={searchParams} />
      <Tabs tabs={tabs} current={current} />
      <div className="mb-4"><RangeForm from={range.fromStr} to={range.toStr} extra={<input type="hidden" name="tab" value={tab} />} /></div>
      {tab === "remit"
        ? <Remittances ctx={ctx} from={range.fromStr} to={range.toStr} />
        : <ReportTableView t={await scheduleTable(ctx.tenant, tab as ScheduleKey, range.from, range.to)} company={ctx.tenant.legalName || ctx.tenant.name} />}
      {tab !== "remit" && <p className="mt-4 text-center text-xs text-slate-500">{SCHEDULES[tab as ScheduleKey]}: Excel and CSV downloads keep one row per document or employee for upload to the tax authority&apos;s or PFA&apos;s template.</p>}
    </>
  );
}

async function Remittances({ ctx, from, to }: { ctx: Awaited<ReturnType<typeof requireTenant>>; from: string; to: string }) {
  const [list, banks] = await Promise.all([
    db.taxRemittance.findMany({ where: { tenantId: ctx.tenant.id }, include: { bankAccount: true }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.bankAccount.findMany({ where: { tenantId: ctx.tenant.id, active: true } }),
  ]);
  const full = ctx.access.level === "FULL";
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card title="Remittances" pad={false} className="lg:col-span-2">
        {list.length === 0 ? <Empty>No remittances yet.</Empty> : (
          <table className="table">
            <thead><tr><th>Tax</th><th>Period</th><th>Paid on</th><th>Bank</th><th>Status</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td><Link className="link" href={`/app/tax/remittances/${r.id}`}>{r.kind}</Link></td>
                  <td>{fmtDate(r.periodFrom)} – {fmtDate(r.periodTo)}</td><td>{fmtDate(r.date)}</td><td>{r.bankAccount.name}</td>
                  <td><StatusBadge status={r.status} /></td><td className="num">{formatMoney(toMinor(r.amount), ctx.tenant.baseCurrency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {full && (
        <Card title="Record a remittance">
          {banks.length === 0 ? <p className="text-sm text-slate-500">Add a bank account under Treasury first.</p> : (
            <form action={createRemittanceAction} className="space-y-3">
              <Field label="Tax"><select name="kind" className="input">{Object.entries(TAX_KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Period from"><input type="date" name="from" defaultValue={from} className="input" required /></Field>
                <Field label="Period to"><input type="date" name="to" defaultValue={to} className="input" required /></Field>
              </div>
              <Field label="Payment date"><input type="date" name="date" defaultValue={isoDate(new Date())} className="input" required /></Field>
              <Field label="Paid from"><select name="bankAccountId" className="input">{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
              <Field label="Reference" hint="Receipt or payment reference from the tax authority"><input name="reference" className="input" /></Field>
              <SubmitButton>Calculate and submit</SubmitButton>
              <p className="text-xs text-slate-500">The amount comes from the schedule for the period. VAT is remitted net: output VAT is cleared against input VAT in the same entry. Remittances follow the approval matrix (document type: Tax remittance).</p>
            </form>
          )}
        </Card>
      )}
    </div>
  );
}
