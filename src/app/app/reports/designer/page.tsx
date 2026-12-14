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
      {canDesign && (
        <section className="mb-6">
          <h2 className="mb-1 text-lg font-semibold">Start from a template</h2>
          <p className="mb-3 text-sm text-slate-500">One click makes your own copy, which you can then rename and change. Templates use IFRS classifications, so they work with your chart of accounts.</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[...STATEMENT_TEMPLATES.map((t) => ({ ...t, kind: "Statement" })), ...TABLE_TEMPLATES.map((t) => ({ ...t, kind: `Table · ${DATASETS[t.dataset]?.label ?? t.dataset}` }))].map((t) => (
              <form key={t.code} action={createLayoutAction} className="card flex flex-col p-4">
                <input type="hidden" name="template" value={t.code} />
                <span className="text-xs font-medium uppercase tracking-wide text-brand-700">{t.kind}</span>
                <h3 className="mt-1 font-semibold">{t.name}</h3>
                <p className="mt-1 flex-1 text-xs text-slate-500">{t.description}</p>
                <SubmitButton className="btn-secondary btn-sm mt-3 self-start">Use this template</SubmitButton>
              </form>
            ))}
          </div>
        </section>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Your layouts" pad={false} className={canDesign ? "lg:col-span-2" : "lg:col-span-3"}>
          {layouts.length === 0 ? <Empty>No layouts yet. Start from a template above.</Empty> : (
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
          <Card title="Custom start">
            <form action={createLayoutAction} className="space-y-3">
              <Field label="Start from">
                <select name="template" className="input" required>
                  <optgroup label="Blank">
                    <option value="blank-statement">Blank statement</option>
                    {Object.entries(DATASETS).map(([k, d]) => <option key={k} value={`blank-table:${k}`}>Blank table: {d.label}</option>)}
                  </optgroup>
                  <optgroup label="Statement templates">{STATEMENT_TEMPLATES.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</optgroup>
                  <optgroup label="Table templates">{TABLE_TEMPLATES.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</optgroup>
                </select>
              </Field>
              <Field label="Name"><input name="name" className="input" placeholder="e.g. Management P&L" /></Field>
              <Field label="Code (optional)" hint="Short unique code, e.g. PL-MGMT. Left blank, one is made for you."><input name="code" pattern="[A-Za-z0-9-]{2,30}" className="input uppercase" /></Field>
              <SubmitButton>Create</SubmitButton>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
