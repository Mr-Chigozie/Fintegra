import { requireTenant } from "@/lib/context";
import { buildReports, reportRange } from "@/lib/reports";
import type { SearchParams } from "@/components/ui";
import { Heading, M, ReportFrame, Section, Total } from "../shared";

export const metadata = { title: "Financial position" };

export default async function FinancialPositionPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  const range = reportRange(await searchParams, ctx.tenant.fyStartMonth);
  const { financialPosition: f, ratios } = await buildReports(ctx.tenant.id, range);
  return (
    <ReportFrame ctx={ctx} title="Statement of financial position" range={range} asAt report="fp"
      warning={f.balanced ? null : "Assets do not equal equity plus liabilities. Contact support immediately."}>
      <table className="stmt w-full text-sm">
        <tbody>
          <Heading>Non-current assets</Heading>
          <Section lines={f.nonCurrentAssets} />
          <Total label="Total non-current assets" v={f.totalNonCurrentAssets} />
          <Heading>Current assets</Heading>
          <Section lines={f.currentAssets} />
          <Total label="Total current assets" v={f.totalCurrentAssets} />
          <Total label="TOTAL ASSETS" v={f.totalAssets} grand />

          <Heading>Equity</Heading>
          <Section lines={f.equity} />
          {f.unappropriatedProfit !== 0n && <tr><td className="pl-4">Profit / (loss) not yet closed to retained earnings</td><M v={f.unappropriatedProfit} /></tr>}
          <Total label="Total equity" v={f.totalEquity} />
          {f.nonCurrentLiabilities.length > 0 && <><Heading>Non-current liabilities</Heading><Section lines={f.nonCurrentLiabilities} /><Total label="Total non-current liabilities" v={f.totalNonCurrentLiabilities} /></>}
          <Heading>Current liabilities</Heading>
          <Section lines={f.currentLiabilities} />
          <Total label="Total current liabilities" v={f.totalCurrentLiabilities} />
          <Total label="TOTAL EQUITY AND LIABILITIES" v={f.totalEquityAndLiabilities} grand />
        </tbody>
      </table>
      <div className="mt-6 grid grid-cols-3 gap-2 text-sm text-slate-600">
        <div>Current ratio: <b>{ratios.currentRatio?.toFixed(2) ?? "—"}</b></div>
        <div>Quick ratio: <b>{ratios.quickRatio?.toFixed(2) ?? "—"}</b></div>
        <div>Debt to equity: <b>{ratios.debtToEquity?.toFixed(2) ?? "—"}</b></div>
      </div>
    </ReportFrame>
  );
}
