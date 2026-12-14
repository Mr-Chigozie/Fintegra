import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { dayBefore, netBalances } from "@/lib/services/ledger";
import { reportRange } from "@/lib/reports";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isDebitNormal } from "@/lib/accounting/types";
import { Card, Empty, PageHeader, fmtDate, sp, type SearchParams } from "@/components/ui";
import { PrintButton } from "@/components/client";
import { ExportLinks, ReportTableView } from "@/components/report-table";
import { generalLedgerTable } from "@/lib/reporting/build";

export const metadata = { title: "General ledger" };

export default async function Ledger({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  const p = await searchParams;
  const range = reportRange(p, ctx.tenant.fyStartMonth);
  const tenantId = ctx.tenant.id;
  const accounts = await db.account.findMany({ where: { tenantId }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true } });
  const accountId = sp(p.account);
  const account = accounts.find((a) => a.id === accountId);

  let body: React.ReactNode = <Empty>Choose an account, or All accounts, to view the ledger.</Empty>;
  if (accountId === "all") {
    const t = await generalLedgerTable(ctx.tenant, "all", range);
    body = <div className="p-4"><ReportTableView t={t} company={ctx.tenant.legalName || ctx.tenant.name} /></div>;
  } else if (account) {
    const [opening, lines] = await Promise.all([
      netBalances(tenantId, { to: dayBefore(range.from) }).then((m) => m.get(account.id) ?? 0n),
      db.journalLine.findMany({
        where: { tenantId, accountId: account.id, journalEntry: { status: "POSTED", date: { gte: range.from, lte: range.to } } },
        include: { journalEntry: { select: { id: true, number: true, date: true, description: true, reference: true } } },
        orderBy: [{ journalEntry: { date: "asc" } }, { journalEntry: { number: "asc" } }, { lineNo: "asc" }],
      }),
    ]);
    // Present balances in the account's normal direction: Dr for assets/expenses, Cr otherwise
    const sign = isDebitNormal(account.type) ? 1n : -1n;
    let running = opening;
    let td = 0n, tc = 0n;
    body = (
      <table className="table">
        <thead><tr><th>Date</th><th>Journal</th><th>Narration</th><th>Ref</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Balance ({isDebitNormal(account.type) ? "Dr" : "Cr"})</th></tr></thead>
        <tbody>
          <tr className="bg-slate-50"><td>{fmtDate(range.from)}</td><td colSpan={5} className="font-medium">Opening balance</td><td className="num font-medium">{formatMoney(opening * sign)}</td></tr>
          {lines.map((l) => {
            const d = toMinor(l.debit), c = toMinor(l.credit);
            running += d - c; td += d; tc += c;
            return (
              <tr key={l.id}>
                <td className="whitespace-nowrap">{fmtDate(l.journalEntry.date)}</td>
                <td><Link href={`/app/journals/${l.journalEntry.id}`} className="link">{l.journalEntry.number}</Link></td>
                <td>{l.description || l.journalEntry.description}</td>
                <td className="text-slate-500">{l.journalEntry.reference}</td>
                <td className="num">{formatMoney(d, undefined, { blankZero: true })}</td>
                <td className="num">{formatMoney(c, undefined, { blankZero: true })}</td>
                <td className="num">{formatMoney(running * sign)}</td>
              </tr>
            );
          })}
          <tr className="bg-slate-50 font-semibold"><td colSpan={4}>Closing balance at {fmtDate(range.to)}</td><td className="num">{formatMoney(td)}</td><td className="num">{formatMoney(tc)}</td><td className="num">{formatMoney(running * sign)}</td></tr>
        </tbody>
      </table>
    );
  }

  return (
    <>
      <PageHeader title="General ledger" subtitle={account ? `${account.code} ${account.name} · ${fmtDate(range.from)} – ${fmtDate(range.to)} · ${ctx.tenant.baseCurrency}` : accountId === "all" ? `All accounts · ${fmtDate(range.from)} – ${fmtDate(range.to)} · ${ctx.tenant.baseCurrency}` : undefined}
        actions={<>{(account || accountId === "all") && <ExportLinks ctx={ctx} query={`report=gl&account=${accountId}&from=${range.fromStr}&to=${range.toStr}`} />}<PrintButton /></>} />
      <form className="no-print mb-4 flex flex-wrap items-end gap-2">
        <label><span className="label">Account</span>
          <select name="account" defaultValue={accountId} className="input w-80">
            <option value="">Select…</option>
            <option value="all">All accounts (with running balances)</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
          </select>
        </label>
        <label><span className="label">From</span><input type="date" name="from" defaultValue={range.fromStr} className="input" /></label>
        <label><span className="label">To</span><input type="date" name="to" defaultValue={range.toStr} className="input" /></label>
        <button className="btn-secondary">Show</button>
      </form>
      <Card pad={false}>{body}</Card>
    </>
  );
}
