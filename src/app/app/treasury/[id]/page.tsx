import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { reconciliation } from "@/lib/services/treasury";
import { Card, Empty, Flash, PageHeader, Stat, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { treasuryReconAction } from "../../enterprise-actions";

export const metadata = { title: "Bank reconciliation" };

export default async function BankRecon({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant();
  if (!ctx.modules.has("banking")) return <ModuleOff module="banking" />;
  const r = await reconciliation(ctx.tenant.id, id);
  if (!r) notFound();
  const manage = ctx.permissions.has("treasury.manage") && ctx.access.level === "FULL";
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  const contra = manage ? await db.account.findMany({ where: { tenantId: ctx.tenant.id, isActive: true, isPostable: true, id: { not: r.bank.accountId } }, orderBy: { code: "asc" } }) : [];
  const H = ({ intent }: { intent: string }) => <><input type="hidden" name="bankAccountId" value={id} /><input type="hidden" name="intent" value={intent} /></>;

  return (
    <>
      <PageHeader title={`${r.bank.name}: reconciliation`} subtitle={`Ledger account ${r.bank.account.code} ${r.bank.account.name}${r.bank.accountNumber ? ` · ${r.bank.bankName ?? ""} ${r.bank.accountNumber}` : ""}`}
        actions={manage ? <form action={treasuryReconAction}><H intent="auto" /><SubmitButton>Auto-match</SubmitButton></form> : null} />
      <Flash searchParams={searchParams} />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Stat label="Statement balance (imported lines)" value={m(r.statementBalance)} />
        <Stat label="Ledger balance" value={m(r.ledgerBalance)} />
        <Stat label="Unmatched statement lines" value={String(r.unmatchedStatement.length)} hint={m(r.unmatchedStatementTotal)} />
        <Stat label="Unexplained difference" value={m(r.difference)} tone={r.difference === 0n ? "good" : "bad"} hint="Statement + ledger-only − statement-only − ledger" />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Statement lines not in the ledger" pad={false}>
          {r.unmatchedStatement.length === 0 ? <Empty>All statement lines are matched.</Empty> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Description</th><th className="text-right">Amount</th>{manage && <th>Resolve</th>}</tr></thead>
              <tbody>
                {r.unmatchedStatement.map((s) => {
                  const amt = toMinor(s.amount);
                  const candidates = r.ledgerOpen.filter((l) => l.signed === amt);
                  return (
                    <tr key={s.id}>
                      <td className="whitespace-nowrap">{fmtDate(s.date)}</td><td>{s.description}<div className="text-xs text-slate-500">{s.reference}</div></td>
                      <td className="num">{formatMoney(amt)}</td>
                      {manage && <td className="space-y-1">
                        {candidates.length > 0 && <form action={treasuryReconAction} className="flex gap-1"><H intent="match" /><input type="hidden" name="statementLineId" value={s.id} />
                          <select name="journalLineId" className="input py-1 text-xs">{candidates.map((c) => <option key={c.id} value={c.id}>{c.journalEntry.number} {fmtDate(c.journalEntry.date)}</option>)}</select>
                          <SubmitButton className="btn-secondary btn-sm">Match</SubmitButton></form>}
                        <form action={treasuryReconAction} className="flex gap-1"><H intent="post" /><input type="hidden" name="statementLineId" value={s.id} />
                          <select name="accountId" className="input py-1 text-xs" defaultValue={contra.find((a) => a.code === "6200")?.id}>{contra.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
                          <SubmitButton className="btn-secondary btn-sm">Post</SubmitButton></form>
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Ledger entries not on the statement" pad={false}>
          {r.ledgerOpen.length === 0 ? <Empty>All ledger entries are matched.</Empty> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Journal</th><th>Narration</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {r.ledgerOpen.map((l) => (
                  <tr key={l.id}><td className="whitespace-nowrap">{fmtDate(l.journalEntry.date)}</td><td><Link className="link" href={`/app/journals/${l.journalEntryId}`}>{l.journalEntry.number}</Link></td><td className="max-w-xs truncate">{l.description ?? l.journalEntry.description}</td><td className="num">{formatMoney(l.signed)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
      {manage && (
        <Card title="Import bank statement (CSV)" className="mt-6">
          <form action={treasuryReconAction} className="space-y-2">
            <H intent="import" />
            <textarea name="csv" rows={6} required className="input font-mono text-xs" placeholder={"date,description,reference,amount\n2026-01-31,Bank charges,CHG01,-2500\n2026-02-01,Transfer from DISCO,TRF123,1500000"} />
            <p className="text-xs text-slate-500">Columns: date (YYYY-MM-DD), description, reference, and amount (+ in, − out) or money_in and money_out.</p>
            <SubmitButton>Import</SubmitButton>
          </form>
        </Card>
      )}
      {r.stmt.some((s) => s.matchedJournalLineId) && (
        <Card title="Matched lines" pad={false} className="mt-6">
          <table className="table">
            <thead><tr><th>Date</th><th>Statement</th><th>Journal</th><th className="text-right">Amount</th>{manage && <th />}</tr></thead>
            <tbody>
              {r.stmt.filter((s) => s.matchedLine).map((s) => (
                <tr key={s.id}><td>{fmtDate(s.date)}</td><td>{s.description}</td><td><Link className="link" href={`/app/journals/${s.matchedLine!.journalEntryId}`}>{s.matchedLine!.journalEntry.number}</Link></td><td className="num">{formatMoney(toMinor(s.amount))}</td>
                  {manage && <td><form action={treasuryReconAction}><H intent="unmatch" /><input type="hidden" name="statementLineId" value={s.id} /><button className="text-xs text-slate-500 hover:underline">unmatch</button></form></td>}</tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
