import { requireTenant } from "@/lib/context";
import { buildReports, reportRange } from "@/lib/reports";
import { formatMoney } from "@/lib/accounting/money";
import { fmtDate, type SearchParams } from "@/components/ui";
import { ReportFrame } from "../shared";

export const metadata = { title: "Changes in equity" };

export default async function ChangesInEquityPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  const range = reportRange(await searchParams, ctx.tenant.fyStartMonth);
  const { changesInEquity: ce } = await buildReports(ctx.tenant.id, range);
  const cols = [...ce.columns, ce.total];
  const rows: [string, keyof typeof ce.total][] = [
    [`Balance at ${fmtDate(range.from)}`, "opening"],
    ["Profit / (loss) for the period", "profit"],
    ["Other movements (issues of shares, dividends, transfers)", "otherMovements"],
  ];
  return (
    <ReportFrame ctx={ctx} title="Statement of changes in equity" range={range} report="ce">
      <table className="table">
        <thead><tr><th /> {cols.map((c) => <th key={c.label} className="text-right">{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map(([label, key]) => (
            <tr key={key}><td>{label}</td>{cols.map((c) => <td key={c.label} className="num">{formatMoney(c[key] as bigint)}</td>)}</tr>
          ))}
          <tr className="border-t-2 border-slate-800 font-bold">
            <td>Balance at {fmtDate(range.to)}</td>
            {cols.map((c) => <td key={c.label} className="num">{formatMoney(c.closing)}</td>)}
          </tr>
        </tbody>
      </table>
    </ReportFrame>
  );
}
