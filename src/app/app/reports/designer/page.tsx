import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { DATASETS } from "@/lib/reporting/datasets";
import { STATEMENT_TEMPLATES, TABLE_TEMPLATES } from "@/lib/reporting/templates";
import { Badge, Card, Empty, Field, Flash, PageHeader, fmtDateTime, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { createLayoutAction } from "../../v3-actions";

export const metadata = { title: "Report designer" };

export default async function Designer({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("reports.view");
  if (!ctx.modules.has("report_designer")) return <><PageHeader title="Report designer" /><ModuleOff module="report_designer" /></>;
  const layouts = await db.reportLayout.findMany({ where: { tenantId: ctx.tenant.id }, orderBy: [{ active: "desc" }, { kind: "asc" }, { code: "asc" }] });
  const canDesign = ctx.permissions.has("reports.design") && ctx.access.level === "FULL";
  return (
    <>
      <PageHeader title="Report designer" subtitle="Define your own financial statements (rows, account selections, formulas, comparatives, budgets, departments) and table reports (columns, order, grouping, totals), then run them on screen or export to Excel and PDF." />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Layouts" pad={false} className="lg:col-span-2">
          {layouts.length === 0 ? <Empty>No layouts yet. Start from a template on the right.</Empty> : (
            <table className="table">
              <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Updated</th><th /></tr></thead>
              <tbody>
                {layouts.map((l) => (
                  <tr key={l.id} className={l.active ? "" : "opacity-50"}>
                    <td className="font-mono text-xs">{l.code}</td>
                    <td><Link className="link" href={`/app/reports/custom/${l.id}`}>{l.name}</Link>{l.description && <div className="text-xs text-slate-500">{l.description}</div>}</td>
                    <td>{l.kind === "STATEMENT" ? <Badge color="blue">statement</Badge> : <Badge>table · {DATASETS[l.dataset ?? ""]?.label ?? l.dataset}</Badge>}</td>
                    <td className="text-xs text-slate-500">{fmtDateTime(l.updatedAt)}</td>
                    <td className="text-right">{canDesign && <Link className="link text-xs" href={`/app/reports/designer/${l.id}`}>Edit</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {canDesign && (
          <Card title="New layout">
            <form action={createLayoutAction} className="space-y-3">
              <Field label="Start from">
                <select name="template" className="input" required>
                  <optgroup label="Statement templates">{STATEMENT_TEMPLATES.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</optgroup>
                  <optgroup label="Table templates">{TABLE_TEMPLATES.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</optgroup>
                  <optgroup label="Blank">
                    <option value="blank-statement">Blank statement</option>
                    {Object.entries(DATASETS).map(([k, d]) => <option key={k} value={`blank-table:${k}`}>Blank table: {d.label}</option>)}
                  </optgroup>
                </select>
              </Field>
              <Field label="Code" hint="Short unique code, e.g. PL-MGMT"><input name="code" required pattern="[A-Za-z0-9-]{2,30}" className="input uppercase" /></Field>
              <Field label="Name" hint="Leave blank to use the template's name"><input name="name" className="input" /></Field>
              <SubmitButton>Create</SubmitButton>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
