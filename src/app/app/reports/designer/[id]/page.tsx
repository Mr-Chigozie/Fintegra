import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { MEASURES, matches, parseSelection, type StatementDefinition } from "@/lib/reporting/layout";
import { DATASETS, runTable, type TableDefinition } from "@/lib/reporting/datasets";
import { runStatementLayout, type StatementRun } from "@/lib/reporting/run";
import type { ReportTable } from "@/lib/reporting/table";
import { reportRange } from "@/lib/reports";
import { ReportTableView, RangeForm } from "@/components/report-table";
import { SUBTYPE_LABELS } from "@/lib/accounting/types";
import { Card, Field, Flash, PageHeader, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { saveLayoutAction } from "../../../v3-actions";

export const metadata = { title: "Edit layout" };

export default async function EditLayout({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant("reports.design");
  if (!ctx.modules.has("report_designer")) return <ModuleOff module="report_designer" />;
  const l = await db.reportLayout.findFirst({ where: { id, tenantId: ctx.tenant.id } });
  if (!l) notFound();
  const q = await searchParams;
  const [depts, accounts] = await Promise.all([
    db.department.findMany({ where: { tenantId: ctx.tenant.id, active: true }, orderBy: { code: "asc" } }),
    db.account.findMany({ where: { tenantId: ctx.tenant.id, isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true, subtype: true } }),
  ]);

  // Live preview: the saved layout run for the chosen period (default: year to date).
  const range = reportRange(q, ctx.tenant.fyStartMonth);
  const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
  let preview: ReportTable | null = null, previewError: string | null = null, cover: Pick<StatementRun, "missing" | "doubled"> | null = null;
  try {
    if (l.kind === "STATEMENT") {
      const r = await runStatementLayout(ctx.tenant, l.definition as unknown as StatementDefinition, range, l.name);
      preview = r.table; cover = r;
    } else {
      preview = await runTable(ctx.tenant.id, l.dataset!, l.definition as unknown as TableDefinition, range.from, range.to, l.name, [`For the period ${fmt(range.from)} to ${fmt(range.to)} · amounts in ${ctx.tenant.baseCurrency}`]);
    }
  } catch (e) { previewError = (e as Error).message; }
  const PREVIEW_ROWS = 60;
  const shown = preview && preview.rows.length > PREVIEW_ROWS ? { ...preview, rows: preview.rows.slice(0, PREVIEW_ROWS) } : preview;
  const isBalance = l.kind === "STATEMENT" && (l.definition as unknown as StatementDefinition).basis === "BALANCE";
  const ro = ctx.access.level !== "FULL";
  return (
    <>
      <PageHeader title={`Layout ${l.code}`} subtitle={l.kind === "STATEMENT" ? "Statement layout: rows are evaluated top to bottom; formulas may use rows above them." : `Table layout on ${DATASETS[l.dataset!]?.label}`}
        actions={<><Link href={`/app/reports/custom/${l.id}`} className="btn-secondary">Run</Link><Link href="/app/reports/designer" className="btn-secondary">All layouts</Link></>} />
      <Flash searchParams={searchParams} />
      <form action={saveLayoutAction} className="space-y-6">
        <input type="hidden" name="id" value={l.id} />
        <fieldset disabled={ro} className="space-y-6">
          <Card title="General">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><input name="name" defaultValue={l.name} className="input" required /></Field>
              <Field label="Description"><input name="description" defaultValue={l.description ?? ""} className="input" /></Field>
            </div>
          </Card>
          {l.kind === "STATEMENT"
            ? <StatementEditor def={l.definition as unknown as StatementDefinition} extraRows={Number(sp(q.rows)) || 0} depts={depts.map((d) => d.code)} accounts={accounts} />
            : <TableEditor def={l.definition as unknown as TableDefinition} dataset={l.dataset!} />}
          <div className="flex flex-wrap gap-2">
            <SubmitButton name="intent" value="save">Save</SubmitButton>
            <SubmitButton name="intent" value="run" className="btn-secondary">Save and run</SubmitButton>
            {l.kind === "STATEMENT" && <SubmitButton name="intent" value="addRows" className="btn-secondary">Save and add 5 rows</SubmitButton>}
            <SubmitButton name="intent" value="archive" className="btn-secondary" confirm={l.active ? "Archive this layout?" : undefined}>{l.active ? "Archive" : "Restore"}</SubmitButton>
          </div>
        </fieldset>
      </form>

      <section className="mt-10">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Preview</h2>
            <p className="text-sm text-slate-500">The saved layout run on your posted figures. Save to refresh it.{preview && preview.rows.length > PREVIEW_ROWS ? ` Showing the first ${PREVIEW_ROWS} of ${preview.rows.length} rows; run the layout for all of them.` : ""}</p>
          </div>
          <RangeForm from={range.fromStr} to={range.toStr} asAt={isBalance} />
        </div>
        {previewError && <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">This layout cannot run yet: {previewError}</div>}
        {cover && (cover.missing.length > 0 || cover.doubled.length > 0) && (
          <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {cover.missing.length > 0 && <p><b>Not covered:</b> {cover.missing.length} account(s) with activity are in no row: {cover.missing.slice(0, 12).map((a) => `${a.code} ${a.name}`).join(", ")}{cover.missing.length > 12 ? "…" : ""}. Add them to a row so the statement agrees with the ledger.</p>}
            {cover.doubled.length > 0 && <p className="mt-1"><b>Counted twice:</b> {cover.doubled.slice(0, 12).map((a) => a.code).join(", ")} appear in more than one accounts row.</p>}
          </div>
        )}
        {cover && cover.missing.length === 0 && cover.doubled.length === 0 && <p className="mb-3 text-sm text-emerald-700">✓ Every account with activity is counted exactly once.</p>}
        {shown && <ReportTableView t={shown} company={ctx.tenant.legalName || ctx.tenant.name} />}
      </section>
    </>
  );
}

type Acct = { id: string; code: string; name: string; type: string; subtype: string };

/** How many accounts a row's selection picks up, for the hint under the input. */
function selectionHint(select: string | undefined, accounts: Acct[]): { text: string; title: string; bad: boolean } | null {
  if (!select?.trim()) return null;
  try {
    const sel = parseSelection(select);
    const hit = accounts.filter((a) => matches(sel, a as never));
    if (!hit.length) return { text: "Matches no accounts", title: "", bad: true };
    const list = hit.map((a) => `${a.code} ${a.name}`);
    return { text: `${hit.length} account${hit.length === 1 ? "" : "s"}: ${hit.slice(0, 4).map((a) => a.code).join(", ")}${hit.length > 4 ? "…" : ""}`, title: list.join("\n"), bad: false };
  } catch (e) { return { text: (e as Error).message, title: "", bad: true }; }
}

function StatementEditor({ def, extraRows, depts, accounts }: { def: StatementDefinition; extraRows: number; depts: string[]; accounts: Acct[] }) {
  const rows = [...def.rows, ...Array.from({ length: Math.max(extraRows - def.rows.length, def.rows.length ? 3 : 10) }, () => null)];
  const cols = [...def.columns, ...Array.from({ length: Math.max(0, 6 - def.columns.length) }, () => null)];
  return (
    <>
      <Card title="Basis and columns">
        <div className="mb-4 max-w-md">
          <Field label="Basis" hint="Period: movements between the dates (profit or loss, income and expenditure). Balance: balances at the end date (financial position).">
            <select name="basis" defaultValue={def.basis} className="input"><option value="PERIOD">Period (movements)</option><option value="BALANCE">Balance (as at end date)</option></select>
          </Field>
        </div>
        <table className="table">
          <thead><tr><th>Column heading</th><th>Measure</th><th>Department (optional)</th></tr></thead>
          <tbody>
            {cols.map((c, i) => (
              <tr key={i}>
                <td><input name={`col_label_${i}`} defaultValue={c?.label ?? ""} className="input" /></td>
                <td><select name={`col_measure_${i}`} defaultValue={c?.measure ?? ""} className="input"><option value="">(not used)</option>{Object.entries(MEASURES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                <td><input name={`col_dept_${i}`} defaultValue={c?.department ?? ""} list="dept-codes" className="input uppercase" placeholder="All" /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <datalist id="dept-codes">{depts.map((d) => <option key={d} value={d} />)}</datalist>
        <datalist id="account-codes">{accounts.map((a) => <option key={a.id} value={a.code}>{a.name}</option>)}</datalist>
      </Card>
      <Card title="Rows" pad={false}>
        <input type="hidden" name="rowCount" value={rows.length} />
        <div className="overflow-x-auto">
          <table className="table text-xs">
            <thead>
              <tr><th className="w-14">Order</th><th>Type</th><th>Row id</th><th>Label</th><th>Accounts (selection) or formula</th><th>Sign</th><th>Style</th><th>Indent</th><th title="Show one line per account">Detail</th><th title="Hide when all zero">Hide 0</th><th>Delete</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td><input name={`row_order_${i}`} defaultValue={(i + 1) * 10} className="input w-14 text-right" /></td>
                  <td>
                    <select name={`row_type_${i}`} defaultValue={r?.type ?? ""} className="input">
                      <option value="">—</option><option value="heading">Heading</option><option value="accounts">Accounts</option><option value="formula">Formula</option><option value="blank">Blank line</option>
                    </select>
                  </td>
                  <td><input name={`row_id_${i}`} defaultValue={r?.id ?? ""} className="input w-24 font-mono" placeholder="e.g. revenue" /></td>
                  <td><input name={`row_label_${i}`} defaultValue={r?.label ?? ""} className="input min-w-48" /></td>
                  <td className="min-w-72">
                    <input name={`row_select_${i}`} defaultValue={r?.select ?? ""} list="account-codes" className="input mb-1 font-mono" placeholder="accounts: 4000-4999, subtype:REVENUE, !4150" />
                    {(() => { const h = r?.type === "accounts" ? selectionHint(r.select, accounts) : null; return h ? <p className={`mb-1 text-[11px] ${h.bad ? "text-red-700" : "text-slate-500"}`} title={h.title}>{h.text}</p> : null; })()}
                    <input name={`row_formula_${i}`} defaultValue={r?.formula ?? ""} className="input font-mono" placeholder="formula: revenue - cost_of_sales" />
                  </td>
                  <td><select name={`row_sign_${i}`} defaultValue={String(r?.sign ?? 1)} className="input"><option value="1">Dr +</option><option value="-1">Cr +</option></select></td>
                  <td><select name={`row_style_${i}`} defaultValue={r?.style ?? "normal"} className="input"><option value="normal">Normal</option><option value="bold">Bold</option><option value="total">Total</option><option value="grand">Grand total</option></select></td>
                  <td><input name={`row_indent_${i}`} defaultValue={r?.indent ?? 0} className="input w-12 text-right" /></td>
                  <td className="text-center"><input type="checkbox" name={`row_detail_${i}`} defaultChecked={r?.detail} /></td>
                  <td className="text-center"><input type="checkbox" name={`row_hide_${i}`} defaultChecked={r?.hideIfZero} /></td>
                  <td className="text-center">{r && <input type="checkbox" name={`row_delete_${i}`} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="p-4"><Field label="Notes printed under the statement"><input name="notes" defaultValue={def.notes ?? ""} className="input" /></Field></div>
      </Card>
      <Card title="How to write rows">
        <div className="grid gap-4 text-xs text-slate-600 md:grid-cols-2">
          <div>
            <p className="mb-1 font-semibold text-slate-800">Account selections</p>
            <ul className="list-disc space-y-0.5 pl-4">
              <li><code>4000</code> one account · <code>4000-4999</code> a range · <code>41*</code> codes starting 41</li>
              <li><code>type:INCOME</code> · <code>type:EXPENSE</code> · <code>type:ASSET</code> · <code>type:LIABILITY</code> · <code>type:EQUITY</code></li>
              <li><code>!4150</code> or <code>!subtype:FINANCE_COST</code> excludes accounts</li>
              <li>Sign <b>Cr +</b> shows credit balances (income, liabilities, equity) as positive.</li>
            </ul>
          </div>
          <div>
            <p className="mb-1 font-semibold text-slate-800">Formulas and classifications</p>
            <ul className="list-disc space-y-0.5 pl-4">
              <li>Use row ids of rows above: <code>gross - opex + other</code>, <code>(a + b) - c</code>, <code>tax * 0.3</code>, <code>total / 12</code>.</li>
              <li>Order numbers set the sequence; leave gaps (10, 20, 30) to insert rows later.</li>
            </ul>
            <p className="mt-2">Classifications: {Object.keys(SUBTYPE_LABELS).map((k) => <code key={k} className="mr-1">subtype:{k}</code>)}</p>
          </div>
        </div>
      </Card>
    </>
  );
}

function TableEditor({ def, dataset }: { def: TableDefinition; dataset: string }) {
  const ds = DATASETS[dataset];
  const pos = new Map(def.columns.map((c, i) => [c.field, { order: (i + 1) * 10, label: c.label ?? "" }]));
  return (
    <>
      <Card title="Columns" pad={false}>
        <table className="table">
          <thead><tr><th>Show</th><th>Field</th><th className="w-24">Order</th><th>Heading (optional)</th></tr></thead>
          <tbody>
            {ds.fields.map((f, i) => (
              <tr key={f.key}>
                <td><input type="checkbox" name={`fld_on_${f.key}`} defaultChecked={pos.has(f.key)} /></td>
                <td>{f.label} <span className="text-xs text-slate-400">{f.kind}</span></td>
                <td><input name={`fld_order_${f.key}`} defaultValue={pos.get(f.key)?.order ?? 500 + i * 10} className="input w-20 text-right" /></td>
                <td><input name={`fld_label_${f.key}`} defaultValue={pos.get(f.key)?.label ?? ""} placeholder={f.label} className="input" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Sorting, grouping and filters">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Sort by" hint="Within each group"><select name="sortBy" defaultValue={def.sortBy ?? ""} className="input"><option value="">(as loaded)</option>{ds.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field>
          <Field label="Direction"><select name="sortDir" defaultValue={def.sortDir ?? "asc"} className="input"><option value="asc">Ascending</option><option value="desc">Descending</option></select></Field>
          <Field label="Group by (with subtotals)"><select name="groupBy" defaultValue={def.groupBy ?? ""} className="input"><option value="">No grouping</option>{ds.fields.filter((f) => f.kind !== "money").map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field>
          <Field label="Then group by" hint="A second level inside the first, e.g. department then account"><select name="groupBy2" defaultValue={def.groupBy2 ?? ""} className="input"><option value="">No second level</option>{ds.fields.filter((f) => f.kind !== "money").map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field>
        </div>
        <div className="mt-3 flex flex-wrap gap-6">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="totals" defaultChecked={def.totals} /> Totals for money columns</label>
          {ds.openings && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="balances" defaultChecked={def.balances} /> Balance brought forward and running balance <span className="text-xs text-slate-500">(group by account, no second level)</span></label>}
        </div>
        {ds.filters.length > 0 && (
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {ds.filters.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                {f.options
                  ? <select name={`filter_${f.key}`} defaultValue={def.filters?.[f.key] ?? ""} className="input">{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                  : <input name={`filter_${f.key}`} defaultValue={def.filters?.[f.key] ?? ""} className="input" />}
              </Field>
            ))}
          </div>
        )}
        <p className="mt-3 text-xs text-slate-500">{ds.description} The report period is chosen when the layout is run.</p>
      </Card>
    </>
  );
}
