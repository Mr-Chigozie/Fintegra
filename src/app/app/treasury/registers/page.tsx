import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { facilityRegister } from "@/lib/services/registers";
import { MATURITY_BUCKETS } from "@/lib/finance/treasury";
import { Card, Empty, Field, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff, TREASURY_TABS, Tabs } from "@/components/enterprise";
import { createFacilityAction, facilityAction } from "../../v3-actions";

export const metadata = { title: "Investments and borrowings" };

export default async function Registers({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("treasury.manage");
  if (!ctx.modules.has("banking")) return <><PageHeader title="Treasury" /><ModuleOff module="banking" /></>;
  const tid = ctx.tenant.id;
  const today = new Date(`${isoDate(new Date())}T00:00:00Z`);
  const [reg, banks, accounts] = await Promise.all([
    facilityRegister(tid, today),
    db.bankAccount.findMany({ where: { tenantId: tid, active: true } }),
    db.account.findMany({ where: { tenantId: tid, isActive: true, isPostable: true }, orderBy: { code: "asc" } }),
  ]);
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  const full = ctx.access.level === "FULL";
  const opts = (types: string[]) => accounts.filter((a) => types.includes(a.type)).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>);
  const section = (kind: "INVESTMENT" | "BORROWING") => {
    const rows = reg.rows.filter((r) => r.f.kind === kind);
    return rows.length === 0 ? <Empty>None recorded.</Empty> : (
      <table className="table">
        <thead><tr><th>Reference</th><th>Counterparty</th><th>Rate</th><th>Start</th><th>Maturity</th><th>Status</th><th className="text-right">Outstanding</th><th className="text-right">Accrued interest</th><th className="text-right">Not yet accrued</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.f.id} className={r.f.status === "CLOSED" ? "opacity-60" : ""}>
              <td><Link className="link" href={`/app/treasury/registers/${r.f.id}`}>{r.f.reference}</Link><div className="text-xs text-slate-500">{r.f.instrument}</div></td>
              <td>{r.f.counterparty}</td><td>{(r.f.rateBp / 100).toFixed(2)}%</td><td>{fmtDate(r.f.startDate)}</td>
              <td>{fmtDate(r.f.maturityDate)}{r.f.status === "ACTIVE" && <div className={`text-xs ${r.daysToMaturity <= 30 ? "text-amber-700" : "text-slate-500"}`}>{r.daysToMaturity <= 0 ? "due" : `${r.daysToMaturity} days`}</div>}</td>
              <td><StatusBadge status={r.f.status} /></td>
              <td className="num">{m(r.outstanding)}</td><td className="num">{m(r.accrued)}</td><td className="num">{m(r.unaccrued)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  };
  return (
    <>
      <PageHeader title="Treasury" subtitle="Investment and borrowing registers: placements and drawdowns, interest accrual, repayments and maturity profile." />
      <Tabs tabs={TREASURY_TABS} current="/app/treasury/registers" />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Investments" pad={false}>{section("INVESTMENT")}</Card>
          <Card title="Borrowings" pad={false}>{section("BORROWING")}</Card>
          <Card title="Maturity profile (outstanding principal)" pad={false}>
            <table className="table">
              <thead><tr><th /><th className="text-right">Investments</th><th className="text-right">Borrowings</th><th className="text-right">Net</th></tr></thead>
              <tbody>
                {MATURITY_BUCKETS.map((b, i) => (
                  <tr key={b}><td>{b}</td><td className="num">{m(reg.investments[i])}</td><td className="num">{m(reg.borrowings[i])}</td><td className="num">{m(reg.investments[i] - reg.borrowings[i])}</td></tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
        {full && (
          <div className="space-y-6">
            <Card title="Month-end interest accrual">
              <form action={facilityAction} className="flex gap-2">
                <input type="hidden" name="intent" value="accrueAll" />
                <input type="date" name="date" defaultValue={isoDate(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)))} className="input" />
                <SubmitButton className="btn-secondary">Accrue all</SubmitButton>
              </form>
              <p className="mt-2 text-xs text-slate-500">Posts simple interest on every active facility from its last accrual to the date.</p>
            </Card>
            <Card title="New investment or borrowing">
              {banks.length === 0 ? <p className="text-sm text-slate-500">Add a bank account first.</p> : (
                <form action={createFacilityAction} className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Type"><select name="kind" className="input"><option value="INVESTMENT">Investment</option><option value="BORROWING">Borrowing</option></select></Field>
                    <Field label="Reference"><input name="reference" required className="input uppercase" placeholder="FD-2026-01" /></Field>
                    <Field label="Counterparty"><input name="counterparty" required className="input" /></Field>
                    <Field label="Instrument"><input name="instrument" required className="input" placeholder="Fixed deposit / T-bill / term loan" /></Field>
                    <Field label="Principal"><input name="principal" required className="input text-right" /></Field>
                    <Field label="Rate % p.a."><input name="rate" required className="input text-right" /></Field>
                    <Field label="Start"><input type="date" name="startDate" defaultValue={isoDate(today)} required className="input" /></Field>
                    <Field label="Maturity"><input type="date" name="maturityDate" required className="input" /></Field>
                  </div>
                  <Field label="Day basis"><select name="dayBasis" className="input"><option value="365">Actual/365</option><option value="360">Actual/360</option></select></Field>
                  <Field label="Bank account"><select name="bankAccountId" className="input">{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
                  <Field label="Principal account" hint="Investment: an asset. Borrowing: a liability (e.g. 2300 / 2500)."><select name="principalAccountId" className="input" required><option value="" />{opts(["ASSET", "LIABILITY"])}</select></Field>
                  <Field label="Interest account" hint="Blank uses the account mapping (interest income or expense)"><select name="interestAccountId" className="input"><option value="">(from account mapping)</option>{opts(["INCOME", "EXPENSE"])}</select></Field>
                  <Field label="Accrued interest account" hint="Investment: accrued interest receivable (asset). Borrowing: interest payable (liability)."><select name="accruedAccountId" className="input" required><option value="" />{opts(["ASSET", "LIABILITY"])}</select></Field>
                  <SubmitButton>Record and post</SubmitButton>
                </form>
              )}
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
