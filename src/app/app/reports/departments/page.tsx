import { Fragment } from "react";
import { requireTenant } from "@/lib/context";
import { departmentalReport, reportRange } from "@/lib/reports";
import { formatMoney } from "@/lib/accounting/money";
import type { SearchParams } from "@/components/ui";
import { ReportFrame } from "../shared";

export const metadata = { title: "Departmental report" };

export default async function DepartmentsReport({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  const range = reportRange(await searchParams, ctx.tenant.fyStartMonth);
  const d = await departmentalReport(ctx.tenant.id, range);
  const f = (v: bigint) => formatMoney(v, undefined, { blankZero: true });
  return (
    <ReportFrame ctx={ctx} title="Departmental income and expenditure" range={range} report="dept">
      {d.rows.length === 0 ? <p className="text-sm text-slate-500">No income or expenditure in this period.</p> : (
        <table className="table">
          <thead><tr><th>Department</th><th className="text-right">Income</th><th className="text-right">Expenditure</th><th className="text-right">Surplus / (deficit)</th></tr></thead>
          <tbody>
            {d.rows.map((x) => (
              <Fragment key={x.id}>
                <tr className="font-medium"><td>{x.code} {x.name}</td><td className="num">{f(x.income)}</td><td className="num">{f(x.expense)}</td><td className="num">{formatMoney(x.income - x.expense)}</td></tr>
                {[...x.byAccount.entries()].filter(([, v]) => v !== 0n).sort(([a], [b]) => d.accounts.get(a)!.code.localeCompare(d.accounts.get(b)!.code)).map(([acc, v]) => {
                  const a = d.accounts.get(acc)!;
                  return <tr key={`${x.id}:${acc}`} className="text-xs text-slate-500"><td className="pl-8">{a.code} {a.name}</td><td className="num">{a.type === "INCOME" ? f(v) : ""}</td><td className="num">{a.type === "EXPENSE" ? f(v) : ""}</td><td /></tr>;
                })}
              </Fragment>
            ))}
            <tr className="grand"><td>Total</td><td className="num">{formatMoney(d.totalIncome)}</td><td className="num">{formatMoney(d.totalExpense)}</td><td className="num">{formatMoney(d.totalIncome - d.totalExpense)}</td></tr>
          </tbody>
        </table>
      )}
      <p className="mt-4 text-xs text-slate-500">Departments come from the department tagged on each journal line. Payroll, invoices and bills carry their department automatically.</p>
    </ReportFrame>
  );
}
