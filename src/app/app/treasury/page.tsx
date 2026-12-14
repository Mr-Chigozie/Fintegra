import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { cashForecast, cashPosition } from "@/lib/services/treasury";
import { isoDate } from "@/lib/services/ledger";
import { Card, Empty, Field, Flash, PageHeader, Stat, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff, TREASURY_TABS, Tabs } from "@/components/enterprise";
import { createBankAccountAction, forecastItemAction } from "../enterprise-actions";

export const metadata = { title: "Treasury" };

export default async function Treasury({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  if (!ctx.modules.has("banking")) return <><PageHeader title="Treasury" /><ModuleOff module="banking" /></>;
  const tid = ctx.tenant.id;
  const [pos, fc, banks, cashAccounts] = await Promise.all([
    cashPosition(tid), cashForecast(tid),
    db.bankAccount.findMany({ where: { tenantId: tid }, include: { account: true, _count: { select: { statementLines: { where: { matchedJournalLineId: null } } } } }, orderBy: { name: "asc" } }),
    db.account.findMany({ where: { tenantId: tid, subtype: "CASH_AND_BANK", isPostable: true, isActive: true, bankAccounts: { none: {} } }, orderBy: { code: "asc" } }),
  ]);
  const cur = ctx.tenant.baseCurrency;
  const m = (v: bigint) => formatMoney(v, cur);
  const manage = ctx.permissions.has("treasury.manage") && ctx.access.level === "FULL";
  const lowest = fc.weeks.reduce((a, w) => (w.closing < a ? w.closing : a), fc.opening);
  const inflow = fc.weeks.reduce((t, w) => t + w.inflow, 0n);
  const outflow = fc.weeks.reduce((t, w) => t + w.outflow, 0n);

  return (
    <>
      <PageHeader title="Treasury and cash management" subtitle="Cash position from the posted ledger, a 13-week forecast from open invoices, bills, payroll and planned items, and bank reconciliation." />
      <Tabs tabs={TREASURY_TABS} current="/app/treasury" />
      <Flash searchParams={searchParams} />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Stat label="Cash position" value={m(pos.total)} />
        <Stat label="Expected inflows (13 wks)" value={m(inflow)} />
        <Stat label="Expected outflows (13 wks)" value={m(outflow)} />
        <Stat label="Lowest forecast balance" value={m(lowest)} tone={lowest < 0n ? "bad" : "default"} />
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Bank accounts" pad={false}>
            {banks.length === 0 ? <Empty>No bank accounts yet. Add one to record receipts, payments and reconciliations.</Empty> : (
              <table className="table">
                <thead><tr><th>Name</th><th>Bank</th><th>Account no.</th><th>Ledger</th><th className="text-right">Ledger balance</th><th className="text-right">Unreconciled lines</th></tr></thead>
                <tbody>
                  {banks.map((b) => (
                    <tr key={b.id}>
                      <td><Link className="link" href={`/app/treasury/${b.id}`}>{b.name}</Link></td><td>{b.bankName}</td><td>{b.accountNumber}</td>
                      <td className="text-xs">{b.account.code}</td>
                      <td className="num">{m(pos.rows.find((r) => r.account.id === b.accountId)?.balance ?? 0n)}</td>
                      <td className="num">{b._count.statementLines || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card title="Cash position by account" pad={false}>
            <table className="table">
              <tbody>
                {pos.rows.map((r) => <tr key={r.account.id}><td>{r.account.code} {r.account.name}</td><td className="num">{m(r.balance)}</td></tr>)}
                <tr className="font-semibold"><td>Total</td><td className="num">{m(pos.total)}</td></tr>
              </tbody>
            </table>
          </Card>
          <Card title="13-week cash forecast" pad={false}>
            <table className="table">
              <thead><tr><th>Week from</th><th className="text-right">Inflows</th><th className="text-right">Outflows</th><th className="text-right">Closing balance</th></tr></thead>
              <tbody>
                <tr className="text-slate-500"><td>Opening (today)</td><td /><td /><td className="num">{m(fc.opening)}</td></tr>
                {fc.weeks.map((w, i) => (
                  <tr key={i}><td>{fmtDate(w.start)}{i === 0 ? " (incl. overdue)" : ""}</td><td className="num">{formatMoney(w.inflow, undefined, { blankZero: true })}</td><td className="num">{formatMoney(w.outflow, undefined, { blankZero: true })}</td><td className={`num ${w.closing < 0n ? "font-semibold text-red-700" : ""}`}>{m(w.closing)}</td></tr>
                ))}
              </tbody>
            </table>
            <p className="px-4 py-3 text-xs text-slate-500">Sources: posted and pending invoices (inflow at due date), bills (outflow at due date), unpaid net payroll, and the planned items on the right.</p>
          </Card>
        </div>
        <div className="space-y-6">
          {manage && (
            <Card title="Add bank account">
              {cashAccounts.length === 0 ? <p className="text-sm text-slate-500">Every cash and bank ledger account already has a bank account. Add a ledger account (classification: cash and cash equivalents) first.</p> : (
                <form action={createBankAccountAction} className="space-y-3">
                  <Field label="Name"><input name="name" required placeholder="e.g. CBN TSA Main" className="input" /></Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Bank"><input name="bankName" className="input" /></Field>
                    <Field label="Account no."><input name="accountNumber" className="input" /></Field>
                  </div>
                  <Field label="Ledger account"><select name="accountId" className="input">{cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></Field>
                  <SubmitButton>Add</SubmitButton>
                </form>
              )}
            </Card>
          )}
          <Card title="Planned cash items">
            <ul className="mb-4 space-y-1 text-sm">
              {fc.items.length === 0 && <li className="text-slate-500">None</li>}
              {fc.items.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-2">
                  <span>{fmtDate(i.date)} · {i.description}</span>
                  <span className="flex items-center gap-2"><span className="tabular-nums">{formatMoney(toMinor(i.amount))}</span>
                    {manage && <form action={forecastItemAction}><input type="hidden" name="intent" value="delete" /><input type="hidden" name="id" value={i.id} /><button className="text-xs text-red-700 hover:underline">remove</button></form>}
                  </span>
                </li>
              ))}
            </ul>
            {manage && (
              <form action={forecastItemAction} className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <input type="date" name="date" defaultValue={isoDate(new Date())} className="input" />
                  <select name="direction" className="input"><option value="in">Inflow</option><option value="out">Outflow</option></select>
                </div>
                <input name="description" placeholder="Description, e.g. FGN subsidy tranche" className="input" />
                <input name="amount" placeholder="Amount" className="input text-right" />
                <SubmitButton className="btn-secondary">Add item</SubmitButton>
              </form>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
