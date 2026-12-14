import Link from "next/link";
import { requireTenant } from "@/lib/context";
import { buildReports, reportRange } from "@/lib/reports";
import { formatMoney } from "@/lib/accounting/money";
import type { SearchParams } from "@/components/ui";
import { ReportFrame } from "../shared";

export const metadata = { title: "Trial balance" };

export default async function TrialBalancePage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  const range = reportRange(await searchParams, ctx.tenant.fyStartMonth);
  const { trialBalance: tb } = await buildReports(ctx.tenant.id, range);
  return (
    <ReportFrame ctx={ctx} title="Trial balance" range={range} asAt report="tb" warning={tb.balanced ? null : "The trial balance does not balance. Contact support immediately."}>
      <table className="table">
        <thead><tr><th className="w-20">Code</th><th>Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead>
        <tbody>
          {tb.rows.map((r) => (
            <tr key={r.account.id}>
              <td className="font-mono">{r.account.code}</td>
              <td><Link href={`/app/ledger?account=${r.account.id}&to=${range.toStr}`} className="hover:underline">{r.account.name}</Link></td>
              <td className="num">{formatMoney(r.debit, undefined, { blankZero: true })}</td>
              <td className="num">{formatMoney(r.credit, undefined, { blankZero: true })}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-slate-800 font-bold">
            <td colSpan={2}>Totals {tb.balanced ? "✓" : "✗"}</td>
            <td className="num">{formatMoney(tb.totalDebit)}</td>
            <td className="num">{formatMoney(tb.totalCredit)}</td>
          </tr>
        </tbody>
      </table>
    </ReportFrame>
  );
}
