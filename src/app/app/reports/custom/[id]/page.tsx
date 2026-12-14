import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { reportRange } from "@/lib/reports";
import { runStatementLayout, type StatementRun } from "@/lib/reporting/run";
import { runTable, type TableDefinition } from "@/lib/reporting/datasets";
import type { StatementDefinition } from "@/lib/reporting/layout";
import type { ReportTable } from "@/lib/reporting/table";
import { Flash, PageHeader, sp, type SearchParams } from "@/components/ui";
import { PrintButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { ExportLinks, RangeForm, ReportTableView } from "@/components/report-table";

export const metadata = { title: "Report" };

export default async function RunLayout({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant("reports.view");
  if (!ctx.modules.has("report_designer")) return <ModuleOff module="report_designer" />;
  const l = await db.reportLayout.findFirst({ where: { id, tenantId: ctx.tenant.id } });
  if (!l) notFound();
  const q = await searchParams;
  const range = reportRange(q, ctx.tenant.fyStartMonth);
  const dept = sp(q.dept).toUpperCase();
  const depts = await db.department.findMany({ where: { tenantId: ctx.tenant.id, active: true }, orderBy: { code: "asc" } });
  let table: ReportTable | null = null, error: string | null = null, cover: Pick<StatementRun, "missing" | "doubled"> | null = null;
  try {
    if (l.kind === "STATEMENT") {
      const r = await runStatementLayout(ctx.tenant, l.definition as unknown as StatementDefinition, range, l.name, dept || undefined);
      table = r.table; cover = r;
    } else {
      const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
      table = await runTable(ctx.tenant.id, l.dataset!, l.definition as unknown as TableDefinition, range.from, range.to, l.name, [`For the period ${fmt(range.from)} to ${fmt(range.to)} · amounts in ${ctx.tenant.baseCurrency}`]);
    }
  } catch (e) { error = (e as Error).message; }
  const balance = l.kind === "STATEMENT" && (l.definition as unknown as StatementDefinition).basis === "BALANCE";
  const query = `report=layout:${l.id}&from=${range.fromStr}&to=${range.toStr}${dept ? `&dept=${dept}` : ""}`;
  return (
    <>
      <PageHeader title={l.name} subtitle={l.description ?? undefined}
        actions={<>{ctx.permissions.has("reports.design") && <Link href={`/app/reports/designer/${l.id}`} className="btn-secondary">Edit layout</Link>}<ExportLinks ctx={ctx} query={query} /><PrintButton /></>} />
      <Flash searchParams={searchParams} />
      <div className="mb-4">
        <RangeForm from={range.fromStr} to={range.toStr} asAt={balance} extra={l.kind === "STATEMENT" && depts.length > 0 && (
          <label><span className="label">Department</span><select name="dept" defaultValue={dept} className="input"><option value="">All</option>{depts.map((d) => <option key={d.id} value={d.code}>{d.code} {d.name}</option>)}</select></label>
        )} />
      </div>
      {error && <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">This layout cannot run: {error}</div>}
      {cover && (cover.missing.length > 0 || cover.doubled.length > 0) && (
        <div className="no-print mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {cover.missing.length > 0 && <p><b>Completeness check:</b> {cover.missing.length} account(s) with activity are not in any row: {cover.missing.slice(0, 12).map((a) => a.code).join(", ")}{cover.missing.length > 12 ? "…" : ""}. The statement will not agree with the ledger until they are added.</p>}
          {cover.doubled.length > 0 && <p className="mt-1"><b>Counted twice:</b> {cover.doubled.slice(0, 12).map((a) => a.code).join(", ")} appear in more than one accounts row. Use formula rows for subtotals unless this is intended.</p>}
        </div>
      )}
      {table && <ReportTableView t={table} company={ctx.tenant.legalName || ctx.tenant.name} />}
    </>
  );
}
