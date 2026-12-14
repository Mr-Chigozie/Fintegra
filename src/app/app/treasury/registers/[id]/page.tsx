import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { simpleInterest, daysBetween } from "@/lib/finance/treasury";
import { Card, Empty, Field, Flash, PageHeader, Stat, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff, TREASURY_TABS, Tabs } from "@/components/enterprise";
import { facilityAction } from "../../../v3-actions";

export const metadata = { title: "Facility" };

export default async function FacilityPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const ctx = await requireTenant("treasury.manage");
  if (!ctx.modules.has("banking")) return <><PageHeader title="Treasury" /><ModuleOff module="banking" /></>;
  const { id } = await params;
  const tid = ctx.tenant.id;
  const f = await db.facility.findFirst({ where: { id, tenantId: tid }, include: { bankAccount: true, transactions: { orderBy: [{ date: "asc" }, { createdAt: "asc" }] } } });
  if (!f) notFound();
  const accts = await db.account.findMany({ where: { tenantId: tid, id: { in: [f.principalAccountId, f.interestAccountId, f.accruedAccountId] } } });
  const journals = await db.journalEntry.findMany({ where: { tenantId: tid, id: { in: f.transactions.map((t) => t.journalId).filter((x): x is string => !!x) } }, select: { id: true, number: true } });
  const acct = (aid: string) => { const a = accts.find((x) => x.id === aid); return a ? `${a.code} ${a.name}` : "—"; };
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  const today = new Date(`${isoDate(new Date())}T00:00:00Z`);
  const outstanding = toMinor(f.outstanding);
  const capped = today > f.maturityDate ? f.maturityDate : today;
  const pending = f.status === "ACTIVE" ? simpleInterest(outstanding, f.rateBp, Math.max(0, daysBetween(f.accruedTo ?? f.startDate, capped)), f.dayBasis) : 0n;
  const totalInterest = f.transactions.filter((t) => t.kind === "ACCRUAL").reduce((s, t) => s + toMinor(t.interest), 0n);
  const inv = f.kind === "INVESTMENT";
  const full = ctx.access.level === "FULL" && f.status === "ACTIVE";
  const KIND: Record<string, string> = { OPEN: inv ? "Placement" : "Drawdown", ACCRUAL: "Interest accrual", REPAYMENT: inv ? "Part redemption" : "Repayment", MATURITY: inv ? "Maturity" : "Final repayment" };

  return (
    <>
      <PageHeader title={`${f.reference} · ${f.counterparty}`} subtitle={`${inv ? "Investment" : "Borrowing"} · ${f.instrument} · ${(f.rateBp / 100).toFixed(2)}% p.a. (actual/${f.dayBasis}) · ${fmtDate(f.startDate)} to ${fmtDate(f.maturityDate)}`} actions={<Link href="/app/treasury/registers" className="btn-secondary">All facilities</Link>} />
      <Tabs tabs={TREASURY_TABS} current="/app/treasury/registers" />
      <Flash searchParams={searchParams} />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Stat label="Principal" value={m(toMinor(f.principal))} />
        <Stat label="Outstanding" value={m(outstanding)} />
        <Stat label={inv ? "Accrued interest receivable" : "Interest payable"} value={m(toMinor(f.accruedInterest))} hint={f.accruedTo ? `to ${fmtDate(f.accruedTo)}` : "nothing accrued yet"} />
        <Stat label="Interest not yet accrued" value={m(pending)} hint="to today" />
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Transactions" pad={false}>
            {f.transactions.length === 0 ? <Empty>No transactions.</Empty> : (
              <table className="table">
                <thead><tr><th>Date</th><th>Type</th><th className="text-right">Principal</th><th className="text-right">Interest</th><th>Journal</th></tr></thead>
                <tbody>
                  {f.transactions.map((t) => {
                    const j = journals.find((x) => x.id === t.journalId);
                    return (
                      <tr key={t.id}><td>{fmtDate(t.date)}</td><td>{KIND[t.kind] ?? t.kind}</td><td className="num">{m(toMinor(t.principal))}</td><td className="num">{m(toMinor(t.interest))}</td>
                        <td>{j ? <Link className="link" href={`/app/journals/${j.id}`}>{j.number}</Link> : ""}</td></tr>
                    );
                  })}
                </tbody>
                <tfoot><tr><td colSpan={3}>Total interest accrued to date</td><td className="num">{m(totalInterest)}</td><td /></tr></tfoot>
              </table>
            )}
          </Card>
          <Card title="Accounts">
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-slate-500">Bank</dt><dd>{f.bankAccount.name}</dd>
              <dt className="text-slate-500">{inv ? "Investment (asset)" : "Borrowing (liability)"}</dt><dd>{acct(f.principalAccountId)}</dd>
              <dt className="text-slate-500">{inv ? "Interest income" : "Finance cost"}</dt><dd>{acct(f.interestAccountId)}</dd>
              <dt className="text-slate-500">{inv ? "Accrued interest receivable" : "Interest payable"}</dt><dd>{acct(f.accruedAccountId)}</dd>
              <dt className="text-slate-500">Status</dt><dd><StatusBadge status={f.status} /></dd>
            </dl>
          </Card>
        </div>
        {full && (
          <div className="space-y-6">
            <Card title="Accrue interest">
              <form action={facilityAction} className="space-y-3">
                <input type="hidden" name="id" value={f.id} /><input type="hidden" name="intent" value="accrue" />
                <Field label="Accrue up to"><input type="date" name="date" defaultValue={isoDate(capped)} className="input" /></Field>
                <SubmitButton className="btn-secondary">Post accrual</SubmitButton>
              </form>
            </Card>
            <Card title={inv ? "Redeem / receive interest" : "Repay / pay interest"}>
              <form action={facilityAction} className="space-y-3">
                <input type="hidden" name="id" value={f.id} /><input type="hidden" name="intent" value="settle" />
                <Field label="Date"><input type="date" name="date" defaultValue={isoDate(capped)} className="input" /></Field>
                <Field label="Principal" hint={`Outstanding ${m(outstanding)}. Enter 0 to settle interest only; the full amount closes the facility.`}><input name="principal" defaultValue={today >= f.maturityDate ? toMinor(f.outstanding) === 0n ? "0" : f.outstanding.toString() : "0"} className="input text-right" /></Field>
                <p className="text-xs text-slate-500">Interest is accrued to the date first, then all accrued interest is settled with the principal through {f.bankAccount.name}.</p>
                <SubmitButton>Post settlement</SubmitButton>
              </form>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
