import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney } from "@/lib/accounting/money";
import { budgetVsActual } from "@/lib/services/budgets";
import { Card, Field, Flash, PageHeader, StatusBadge, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ApprovalPanel, BUDGET_STATUS, ModuleOff } from "@/components/enterprise";
import { budgetWorkflowAction, saveBudgetLinesAction } from "../../enterprise-actions";

export const metadata = { title: "Budget" };
const BLANK_ROWS = 10;

export default async function BudgetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant();
  if (!ctx.modules.has("budgets")) return <ModuleOff module="budgets" />;
  const tid = ctx.tenant.id;
  const r = await budgetVsActual(tid, id, new Date());
  if (!r) notFound();
  const { budget, fy, rows } = r;
  const m = (v: bigint) => formatMoney(v, ctx.tenant.baseCurrency);
  const editable = budget.status === "DRAFT" && ctx.permissions.has("budget.manage") && ctx.access.level === "FULL";
  const total = rows.reduce((t, x) => t + x.budget, 0n);
  const sum = (k: "toDate" | "actual" | "committed" | "available") => rows.reduce((t, x) => t + x[k], 0n);

  const [accounts, departments] = editable ? await Promise.all([
    db.account.findMany({ where: { tenantId: tid, isActive: true, isPostable: true, type: { in: ["INCOME", "EXPENSE", "ASSET"] } }, orderBy: { code: "asc" } }),
    db.department.findMany({ where: { tenantId: tid, active: true }, orderBy: { code: "asc" } }),
  ]) : [[], []];
  const editRows = [...budget.lines.map((l) => ({ accountId: l.accountId, departmentId: l.departmentId ?? "", amount: l.amount.toString() })), ...Array.from({ length: BLANK_ROWS }, () => ({ accountId: "", departmentId: "", amount: "" }))];

  return (
    <>
      <PageHeader title={budget.name} subtitle={<>{fy.name} · control: {budget.control.toLowerCase()} · <StatusBadge status={BUDGET_STATUS[budget.status]} /></>} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title={`Budget versus actual (${r.monthsElapsed} of 12 months elapsed)`} pad={false}>
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th>Account</th><th>Dept</th><th className="text-right">Annual budget</th><th className="text-right">Budget to date</th><th className="text-right">Actual</th><th className="text-right">Committed</th><th className="text-right">Available</th><th className="text-right">Used</th></tr></thead>
                <tbody>
                  {rows.map((x) => {
                    const used = x.budget > 0n ? Number(((x.actual + x.committed) * 1000n) / x.budget) / 10 : 0;
                    return (
                      <tr key={x.line.id}>
                        <td className="whitespace-nowrap">{x.line.account.code} {x.line.account.name}</td><td>{x.line.department?.code ?? "All"}</td>
                        <td className="num">{m(x.budget)}</td><td className="num">{m(x.toDate)}</td><td className="num">{m(x.actual)}</td>
                        <td className="num">{formatMoney(x.committed, undefined, { blankZero: true })}</td>
                        <td className={`num ${x.available < 0n ? "text-red-700 font-semibold" : ""}`}>{m(x.available)}</td>
                        <td className={`num ${used > 100 ? "text-red-700" : used > 85 ? "text-amber-700" : ""}`}>{used.toFixed(1)}%</td>
                      </tr>
                    );
                  })}
                  <tr className="font-semibold"><td colSpan={2}>Total</td><td className="num">{m(total)}</td><td className="num">{m(sum("toDate"))}</td><td className="num">{m(sum("actual"))}</td><td className="num">{m(sum("committed"))}</td><td className="num">{m(sum("available"))}</td><td /></tr>
                </tbody>
              </table>
            </div>
            <p className="px-4 py-3 text-xs text-slate-500">Actual = posted ledger movement this financial year. Committed = supplier bills awaiting approval. Income lines show income earned as actual.</p>
          </Card>

          {editable && (
            <Card title="Allocations">
              <form action={saveBudgetLinesAction} className="space-y-3">
                <input type="hidden" name="id" value={budget.id} />
                <input type="hidden" name="rows" value={editRows.length} />
                <Field label="Budget control" className="max-w-xs">
                  <select name="control" defaultValue={budget.control} className="input"><option value="NONE">None</option><option value="WARN">Warn</option><option value="BLOCK">Block</option></select>
                </Field>
                <table className="table">
                  <thead><tr><th>Account</th><th>Department (blank = whole organisation)</th><th className="w-48 text-right">Annual amount</th></tr></thead>
                  <tbody>
                    {editRows.map((row, i) => (
                      <tr key={i}>
                        <td><select name={`acc${i}`} defaultValue={row.accountId} className="input"><option value="" />{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></td>
                        <td><select name={`dept${i}`} defaultValue={row.departmentId} className="input"><option value="" />{departments.map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select></td>
                        <td><input name={`amt${i}`} defaultValue={row.amount} className="input text-right" inputMode="decimal" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="flex gap-2">
                  <SubmitButton name="intent" value="save" className="btn-secondary">Save</SubmitButton>
                  <SubmitButton name="intent" value="submit">Save and submit for approval</SubmitButton>
                </div>
                <p className="text-xs text-slate-500">Save adds {BLANK_ROWS} more blank rows each time. Clear an amount to remove a line.</p>
              </form>
            </Card>
          )}
        </div>
        <div>
          <ApprovalPanel ctx={ctx} docType="BUDGET" docId={budget.id} amount={total} status={budget.status} action={budgetWorkflowAction} hidden={{ id: budget.id }} />
        </div>
      </div>
    </>
  );
}
