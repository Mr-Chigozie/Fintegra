import { requireTenant } from "@/lib/context";
import { buildReports, reportRange } from "@/lib/reports";
import type { SearchParams } from "@/components/ui";
import { Heading, ReportFrame, Section, Total } from "../shared";

export const metadata = { title: "Profit or loss" };

export default async function IncomeStatementPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  const range = reportRange(await searchParams, ctx.tenant.fyStartMonth);
  const { incomeStatement: s, ratios } = await buildReports(ctx.tenant.id, range);
  const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
  return (
    <ReportFrame ctx={ctx} title="Statement of profit or loss" range={range} report="is">
      <table className="stmt w-full text-sm">
        <tbody>
          <Heading>Revenue</Heading>
          <Section lines={s.revenue} />
          <Total label="Total revenue" v={s.totalRevenue} />
          <Heading>Cost of sales</Heading>
          <Section lines={s.costOfSales} />
          <Total label="Gross profit" v={s.grossProfit} />
          {s.otherIncome.length > 0 && <><Heading>Other income</Heading><Section lines={s.otherIncome} /></>}
          <Heading>Operating expenses</Heading>
          <Section lines={s.operatingExpenses} />
          <Total label="Total operating expenses" v={s.totalOperatingExpenses} />
          <Total label="Operating profit" v={s.operatingProfit} />
          {s.financeCosts.length > 0 && <><Heading>Finance costs</Heading><Section lines={s.financeCosts} /></>}
          <Total label="Profit before tax" v={s.profitBeforeTax} />
          {s.incomeTax.length > 0 && <><Heading>Taxation</Heading><Section lines={s.incomeTax} /></>}
          <Total label="Profit / (loss) for the period" v={s.profitForPeriod} grand />
        </tbody>
      </table>
      <div className="mt-6 grid grid-cols-2 gap-2 text-sm text-slate-600 sm:grid-cols-3">
        <div>Gross margin: <b>{pct(ratios.grossMargin)}</b></div>
        <div>Net margin: <b>{pct(ratios.netMargin)}</b></div>
        <div>Return on equity: <b>{pct(ratios.returnOnEquity)}</b></div>
      </div>
    </ReportFrame>
  );
}
