import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toDecimalString, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { fxPreview } from "@/lib/services/registers";
import { rateToScaled, translate } from "@/lib/finance/treasury";
import { Card, Empty, Field, Flash, PageHeader, fmtDate, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff, TREASURY_TABS, Tabs } from "@/components/enterprise";
import { fxAction } from "../../v3-actions";

export const metadata = { title: "Foreign exchange" };

export default async function Fx({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("treasury.manage");
  if (!ctx.modules.has("banking")) return <><PageHeader title="Treasury" /><ModuleOff module="banking" /></>;
  const tid = ctx.tenant.id;
  const q = await searchParams;
  const asAtStr = /^\d{4}-\d{2}-\d{2}$/.test(sp(q.date)) ? sp(q.date) : isoDate(new Date());
  const asAt = new Date(`${asAtStr}T00:00:00Z`);
  const [preview, rates, revals, accounts] = await Promise.all([
    fxPreview(tid, asAt),
    db.currencyRate.findMany({ where: { tenantId: tid }, orderBy: [{ date: "desc" }, { currency: "asc" }], take: 30 }),
    db.fxRevaluation.findMany({ where: { tenantId: tid }, orderBy: { date: "desc" }, take: 12 }),
    db.account.findMany({ where: { tenantId: tid, isActive: true, isPostable: true, type: { in: ["ASSET", "LIABILITY"] } }, orderBy: { code: "asc" } }),
  ]);
  const journals = await db.journalEntry.findMany({ where: { tenantId: tid, id: { in: revals.map((r) => r.journalId).filter((x): x is string => !!x) } }, select: { id: true, number: true } });
  const base = ctx.tenant.baseCurrency;
  const m = (v: bigint) => formatMoney(v, base);
  const full = ctx.access.level === "FULL";

  return (
    <>
      <PageHeader title="Treasury" subtitle={`Exchange rates (units of ${base} per one unit of foreign currency), foreign-currency accounts and period-end revaluation of monetary balances.`} />
      <Tabs tabs={TREASURY_TABS} current="/app/treasury/fx" />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title={`Revaluation at ${fmtDate(asAt)}`} pad={false} actions={
            <form className="flex gap-2"><input type="date" name="date" defaultValue={asAtStr} className="input" /><button className="btn-secondary">Change date</button></form>
          }>
            {preview.length === 0 ? <Empty>No foreign-currency accounts. Mark an account (e.g. a USD bank account or a foreign loan) with its currency on the right.</Empty> : (
              <form action={fxAction}>
                <input type="hidden" name="intent" value="revalue" />
                <input type="hidden" name="date" value={asAtStr} />
                <table className="table">
                  <thead><tr><th>Account</th><th>Currency</th><th className="text-right">Closing rate</th><th className="text-right">Carrying amount ({base})</th><th className="text-right">Foreign balance</th><th className="text-right">At closing rate</th></tr></thead>
                  <tbody>
                    {preview.map((p) => {
                      const carrying = p.account.type === "LIABILITY" ? -p.ledgerNet : p.ledgerNet;
                      const last = p.lastForeign !== null ? (p.lastForeign < 0n ? -p.lastForeign : p.lastForeign) : null;
                      const translated = last !== null && p.rate ? translate(last, rateToScaled(p.rate.rate.toString())) : null;
                      return (
                        <tr key={p.account.id}>
                          <td>{p.account.code} {p.account.name}<input type="hidden" name="accountId" value={p.account.id} /></td>
                          <td>{p.account.currency}</td>
                          <td className="num">{p.rate ? <>{p.rate.rate.toString()}<div className="text-xs text-slate-500">{fmtDate(p.rate.date)}</div></> : <span className="text-amber-700">no rate</span>}</td>
                          <td className="num">{m(carrying)}</td>
                          <td className="text-right"><input name={`foreign_${p.account.id}`} defaultValue={last !== null ? toDecimalString(last) : ""} placeholder={`${p.account.currency} balance`} className="input w-36 text-right" disabled={!full} /></td>
                          <td className="num">{translated !== null ? m(translated) : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="flex items-center justify-between gap-3 p-4">
                  <p className="text-xs text-slate-500">Enter each account&apos;s balance in its own currency (pre-filled from the last revaluation). The difference to the carrying amount is posted to unrealised exchange gain or loss. Leave a row blank to skip it.</p>
                  {full && <SubmitButton>Post revaluation</SubmitButton>}
                </div>
              </form>
            )}
          </Card>
          <Card title="Revaluation history" pad={false}>
            {revals.length === 0 ? <Empty>No revaluations posted.</Empty> : (
              <table className="table">
                <thead><tr><th>Date</th><th className="text-right">Net gain / (loss)</th><th>Journal</th></tr></thead>
                <tbody>
                  {revals.map((r) => { const j = journals.find((x) => x.id === r.journalId); return (
                    <tr key={r.id}><td>{fmtDate(r.date)}</td><td className="num">{m(toMinor(r.totalGain))}</td><td>{j ? <Link className="link" href={`/app/journals/${j.id}`}>{j.number}</Link> : ""}</td></tr>
                  ); })}
                </tbody>
              </table>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          {full && (
            <Card title="Record an exchange rate">
              <form action={fxAction} className="space-y-3">
                <input type="hidden" name="intent" value="rate" />
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Currency"><input name="currency" required maxLength={3} className="input uppercase" placeholder="USD" /></Field>
                  <Field label="Date"><input type="date" name="date" defaultValue={asAtStr} required className="input" /></Field>
                </div>
                <Field label={`Rate (${base} per unit)`}><input name="rate" required className="input text-right" placeholder="1550.25" /></Field>
                <SubmitButton className="btn-secondary">Save rate</SubmitButton>
              </form>
            </Card>
          )}
          {full && (
            <Card title="Foreign-currency account">
              <form action={fxAction} className="space-y-3">
                <input type="hidden" name="intent" value="currency" />
                <Field label="Account"><select name="accountId" className="input" required>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}{a.currency ? ` (${a.currency})` : ""}</option>)}</select></Field>
                <Field label="Currency" hint="Blank removes the marking"><input name="currency" maxLength={3} className="input uppercase" placeholder="USD" /></Field>
                <SubmitButton className="btn-secondary">Save</SubmitButton>
              </form>
            </Card>
          )}
          <Card title="Recent rates" pad={false}>
            {rates.length === 0 ? <Empty>No rates recorded.</Empty> : (
              <table className="table">
                <thead><tr><th>Date</th><th>Currency</th><th className="text-right">Rate</th></tr></thead>
                <tbody>{rates.map((r) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td>{r.currency}</td><td className="num">{r.rate.toString()}</td></tr>)}</tbody>
              </table>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
