import Link from "next/link";
import { db } from "@/lib/db";
import { can, requireTenant } from "@/lib/context";
import { buildReports, pendingApprovals, reportRange } from "@/lib/reports";
import { formatMoney, sum, toMinor } from "@/lib/accounting/money";
import { Card, Empty, Flash, PageHeader, Stat, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { openDocuments } from "@/lib/services/subledger";
import { approvalInbox } from "@/lib/services/approvals";
import { cashPosition } from "@/lib/services/treasury";
import { approvedBudgetFor, budgetVsActual } from "@/lib/services/budgets";

export const metadata = { title: "Dashboard" };

export default async function Dashboard({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const cur = ctx.tenant.baseCurrency;
  const range = reportRange({}, ctx.tenant.fyStartMonth);
  const tid = ctx.tenant.id;
  const has = (k: Parameters<typeof ctx.modules.has>[0]) => ctx.modules.has(k);
  const [r, pending, recent, ar, ap, inbox, cash, budget] = await Promise.all([
    can(ctx, "reports.view") ? buildReports(tid, range) : null,
    pendingApprovals(tid),
    db.journalEntry.findMany({ where: { tenantId: tid }, orderBy: [{ createdAt: "desc" }], take: 8 }),
    has("receivables") ? openDocuments(tid, "INVOICE") : null,
    has("payables") ? openDocuments(tid, "BILL") : null,
    approvalInbox(tid, ctx.user.roleId, ctx.user.id),
    has("banking") && can(ctx, "reports.view") ? cashPosition(tid) : null,
    has("budgets") && can(ctx, "reports.view") ? approvedBudgetFor(db, tid, new Date()).then((b) => (b ? budgetVsActual(tid, b.budget.id, new Date()) : null)) : null,
  ]);
  const today = new Date();
  const total = (xs: { outstanding: bigint }[] | null) => (xs ?? []).reduce((t, d) => t + d.outstanding, 0n);
  const overdueOf = (xs: { outstanding: bigint; dueDate: Date }[] | null) => (xs ?? []).filter((d) => d.dueDate < today).reduce((t, d) => t + d.outstanding, 0n);
  const mine = inbox.filter((i) => i.mine).length;
  const budgetExpense = budget ? budget.rows.filter((x) => x.line.account.type !== "INCOME") : [];
  const bTotal = budgetExpense.reduce((t, x) => t + x.budget, 0n);
  const bUsed = budgetExpense.reduce((t, x) => t + x.actual + x.committed, 0n);

  const fp = r?.financialPosition;
  const line = (label: string) => sum((fp?.currentAssets ?? []).concat(fp?.currentLiabilities ?? []).filter((l) => l.label === label).map((l) => l.amount));
  const is = r?.incomeStatement;
  const expenses = is ? is.totalCostOfSales + is.totalOperatingExpenses + is.totalFinanceCosts + is.totalIncomeTax : 0n;
  const m = (v: bigint) => formatMoney(v, cur);

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle={`Financial year to date: ${fmtDate(range.from)} – ${fmtDate(range.to)}`}
        actions={can(ctx, "journal.create") && ctx.access.level === "FULL" ? <Link href="/app/journals/new" className="btn-primary">New journal entry</Link> : null}
      />
      <Flash searchParams={searchParams} />

      {r && is && fp ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Revenue" value={m(is.totalRevenue + is.totalOtherIncome)} href="/app/reports/income-statement" />
          <Stat label="Expenditure" value={m(expenses)} href="/app/reports/income-statement" />
          <Stat label="Profit / (loss)" value={m(is.profitForPeriod)} tone={is.profitForPeriod >= 0n ? "good" : "bad"} href="/app/reports/income-statement" />
          <Stat label="Cash and bank" value={m(line("Cash and cash equivalents"))} href="/app/reports/cash-flow" />
          <Stat label="Receivables" value={m(line("Trade and other receivables"))} href="/app/reports/financial-position" />
          <Stat label="Payables" value={m(line("Trade and other payables"))} href="/app/reports/financial-position" />
          <Stat label="Pending approvals" value={String(pending)} href="/app/journals?status=PENDING_APPROVAL" tone={pending ? "bad" : "default"} />
          <Stat label="Trial balance" value={r.trialBalance.balanced ? "Balanced" : "OUT OF BALANCE"} tone={r.trialBalance.balanced ? "good" : "bad"} hint={m(r.trialBalance.totalDebit)} href="/app/reports/trial-balance" />
        </div>
      ) : (
        <Card><p className="text-sm text-slate-600">Your role does not include financial reports. Pending approvals: {pending}.</p></Card>
      )}

      {(ar || ap || cash || budget || inbox.length > 0) && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {ar && <Stat label="Receivables (open invoices)" value={m(total(ar))} hint={`${m(overdueOf(ar))} overdue`} tone={overdueOf(ar) > 0n ? "bad" : "default"} href="/app/revenue?view=ageing" />}
          {ap && <Stat label="Payables (open bills)" value={m(total(ap))} hint={`${m(overdueOf(ap))} overdue`} href="/app/expenditure?view=ageing" />}
          {cash && <Stat label="Cash position" value={m(cash.total)} href="/app/treasury" />}
          {budget && <Stat label="Budget utilisation" value={bTotal > 0n ? `${(Number((bUsed * 1000n) / bTotal) / 10).toFixed(1)}%` : "—"} hint={`${budget.budget.name}: ${budget.monthsElapsed}/12 months elapsed`} tone={bTotal > 0n && bUsed * 12n > bTotal * BigInt(Math.max(1, budget.monthsElapsed)) ? "bad" : "default"} href={`/app/budgets/${budget.budget.id}`} />}
          <Stat label="Awaiting my approval" value={String(mine)} hint={`${inbox.length} in the approval matrix`} tone={mine ? "bad" : "default"} href="/app/approvals" />
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card title="Recent journal entries" className="lg:col-span-2" pad={false} actions={<Link href="/app/journals" className="link text-sm">View all</Link>}>
          {recent.length === 0 ? <Empty>No journals yet. <Link className="link" href="/app/journals/new">Record your first transaction</Link> or post opening balances.</Empty> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Number</th><th>Narration</th><th>Status</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {recent.map((j) => (
                  <tr key={j.id}>
                    <td className="whitespace-nowrap">{fmtDate(j.date)}</td>
                    <td><Link href={`/app/journals/${j.id}`} className="link">{j.number}</Link></td>
                    <td className="max-w-xs truncate">{j.description}</td>
                    <td><StatusBadge status={j.status} /></td>
                    <td className="num">{formatMoney(toMinor(j.totalDebit), cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Shortcuts">
          <ul className="space-y-2 text-sm">
            {[
              ["/app/journals/new", "Record a journal entry"],
              ["/app/reports/trial-balance", "Trial balance"],
              ["/app/reports/income-statement", "Profit or loss"],
              ["/app/reports/financial-position", "Statement of financial position"],
              ["/app/reports/cash-flow", "Statement of cash flows"],
              ["/app/ledger", "General ledger"],
              ["/app/periods", "Lock a period / close the year"],
            ].map(([href, label]) => <li key={href}><Link href={href} className="link">{label}</Link></li>)}
          </ul>
          {r && (
            <div className="mt-5 border-t border-slate-200 pt-4 text-sm">
              <div className="label">Key ratios</div>
              <dl className="grid grid-cols-2 gap-y-1">
                <dt className="text-slate-500">Current ratio</dt><dd className="num">{r.ratios.currentRatio?.toFixed(2) ?? "—"}</dd>
                <dt className="text-slate-500">Gross margin</dt><dd className="num">{r.ratios.grossMargin !== null ? `${(r.ratios.grossMargin * 100).toFixed(1)}%` : "—"}</dd>
                <dt className="text-slate-500">Net margin</dt><dd className="num">{r.ratios.netMargin !== null ? `${(r.ratios.netMargin * 100).toFixed(1)}%` : "—"}</dd>
              </dl>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
