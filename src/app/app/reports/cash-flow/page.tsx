import { requireTenant } from "@/lib/context";
import { buildReports, reportRange } from "@/lib/reports";
import type { CashFlowItem } from "@/lib/accounting/statements";
import type { SearchParams } from "@/components/ui";
import { Heading, M, ReportFrame, Total } from "../shared";

export const metadata = { title: "Cash flows" };

const Items = ({ items }: { items: CashFlowItem[] }) => <>{items.map((i) => <tr key={i.label}><td className="pl-4">{i.label}</td><M v={i.amount} /></tr>)}</>;

export default async function CashFlowPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  const range = reportRange(await searchParams, ctx.tenant.fyStartMonth);
  const { cashFlow: c } = await buildReports(ctx.tenant.id, range);
  return (
    <ReportFrame ctx={ctx} title="Statement of cash flows (indirect method)" range={range} report="cf"
      warning={c.reconciles ? null : "Cash flow does not reconcile to the movement in cash. Check account classifications in the chart of accounts."}>
      <table className="stmt w-full text-sm">
        <tbody>
          <Heading>Cash flows from operating activities</Heading>
          <tr><td className="pl-4">Profit / (loss) for the period</td><M v={c.profitForPeriod} /></tr>
          {c.adjustments.length > 0 && <><tr><td className="pl-4 italic text-slate-500">Adjustments for non-cash items:</td><td /></tr><Items items={c.adjustments} /></>}
          {c.workingCapital.length > 0 && <><tr><td className="pl-4 italic text-slate-500">Working capital changes:</td><td /></tr><Items items={c.workingCapital} /></>}
          <Total label="Net cash from operating activities" v={c.netOperating} />
          <Heading>Cash flows from investing activities</Heading>
          <Items items={c.investing} />
          <Total label="Net cash from investing activities" v={c.netInvesting} />
          <Heading>Cash flows from financing activities</Heading>
          <Items items={c.financing} />
          <Total label="Net cash from financing activities" v={c.netFinancing} />
          <Total label="Net increase / (decrease) in cash and cash equivalents" v={c.netChangeInCash} />
          <tr><td>Cash and cash equivalents at beginning of period</td><M v={c.openingCash} /></tr>
          <Total label="Cash and cash equivalents at end of period" v={c.closingCash} grand />
        </tbody>
      </table>
      <p className="mt-4 text-xs text-slate-500">
        Prepared by the indirect method from movements in ledger balances. Ensure accounts are classified correctly
        (e.g. accumulated depreciation, borrowings) for accurate presentation. Year-end closing entries are excluded.
      </p>
    </ReportFrame>
  );
}
