import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { BUSINESS_TYPES, CURRENCIES, MONTH_NAMES } from "@/lib/reference";
import { Card, Field, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { saveCompanyAction, saveDimensionAction } from "../actions";

export const metadata = { title: "Company settings" };

export default async function Settings({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("settings.manage");
  const t = ctx.tenant;
  const [branches, departments, costCentres] = await Promise.all([
    db.branch.findMany({ where: { tenantId: t.id }, orderBy: { code: "asc" } }),
    db.department.findMany({ where: { tenantId: t.id }, orderBy: { code: "asc" } }),
    db.costCentre.findMany({ where: { tenantId: t.id }, orderBy: { code: "asc" } }),
  ]);
  const dims = ctx.modules.has("dimensions");
  const ro = ctx.access.level !== "FULL";

  return (
    <>
      <PageHeader title="Company settings" subtitle={`Company code: ${t.slug}`} actions={<a href="/app/consolidation" className="btn-secondary">Group memberships</a>} />
      <Flash searchParams={searchParams} />
      <form action={saveCompanyAction}>
        <fieldset disabled={ro} className="space-y-6">
          <Card title="Company identity">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Trading name"><input name="name" defaultValue={t.name} required className="input" /></Field>
              <Field label="Registered (legal) name"><input name="legalName" defaultValue={t.legalName ?? ""} className="input" /></Field>
              <Field label="CAC registration number"><input name="rcNumber" defaultValue={t.rcNumber ?? ""} className="input" /></Field>
              <Field label="Tax identification number"><input name="tin" defaultValue={t.tin ?? ""} className="input" /></Field>
              <Field label="Email"><input name="email" type="email" defaultValue={t.email ?? ""} className="input" /></Field>
              <Field label="Phone"><input name="phone" defaultValue={t.phone ?? ""} className="input" /></Field>
              <Field label="Address" className="sm:col-span-2"><textarea name="address" defaultValue={t.address ?? ""} rows={2} className="input" /></Field>
              <Field label="Business type">
                <select name="businessType" defaultValue={t.businessType} className="input">{BUSINESS_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              </Field>
              <Field label="Logo URL (https)" hint={ctx.modules.has("white_label") ? undefined : "Custom branding is available on plans with White label."}>
                <input name="logoUrl" defaultValue={t.logoUrl ?? ""} disabled={!ctx.modules.has("white_label")} className="input" />
              </Field>
            </div>
          </Card>

          <Card title="Accounting configuration">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Reporting framework">
                <select name="reportingFramework" defaultValue={t.reportingFramework} className="input"><option value="IFRS_FOR_SMES">IFRS for SMEs</option><option value="IFRS">Full IFRS</option></select>
              </Field>
              <Field label="Reporting currency" hint="Locked once journals exist.">
                <select name="baseCurrency" defaultValue={t.baseCurrency} className="input">{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
              </Field>
              <Field label="Financial year starts" hint="Locked once journals exist.">
                <select name="fyStartMonth" defaultValue={t.fyStartMonth} className="input">{MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
              </Field>
            </div>
            <label className="mt-4 flex items-start gap-2 text-sm">
              <input type="checkbox" name="requireApproval" defaultChecked={t.requireApproval} disabled={!ctx.modules.has("approvals")} className="mt-1" />
              <span><b>Require approval before posting</b> (maker-checker). Journals must be approved by a different user with approval permission.
                {!ctx.modules.has("approvals") && <span className="text-slate-500"> Available on plans with the approval workflow.</span>}</span>
            </label>
          </Card>

          <Card title="Document numbering & report placeholders">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Journal number prefix" hint="e.g. JV → JV-000123"><input name="journalPrefix" defaultValue={t.journalPrefix} className="input" /></Field>
              <Field label="Invoice prefix"><input name="invoicePrefix" defaultValue={t.invoicePrefix} className="input" /></Field>
              <Field label="Report header" hint="Shown above every report title"><input name="reportHeader" defaultValue={t.reportHeader ?? ""} className="input" /></Field>
              <Field label="Report footer"><input name="reportFooter" defaultValue={t.reportFooter ?? ""} className="input" /></Field>
              <Field label="Invoice footer" className="sm:col-span-2"><textarea name="invoiceFooter" defaultValue={t.invoiceFooter ?? ""} rows={2} className="input" /></Field>
            </div>
          </Card>
          <SubmitButton>Save settings</SubmitButton>
        </fieldset>
      </form>

      <h2 className="mb-3 mt-10 text-lg font-semibold">Analysis dimensions</h2>
      {!dims && <p className="mb-4 text-sm text-slate-500">Tagging postings by branch, department and cost centre is available on plans with the Dimensions module.</p>}
      <div className="grid gap-6 md:grid-cols-3">
        {([["branch", "Branches", branches], ["department", "Departments", departments], ["costCentre", "Cost centres", costCentres]] as const).map(([kind, title, items]) => (
          <Card key={kind} title={title}>
            <ul className="mb-4 space-y-1 text-sm">
              {items.length === 0 && <li className="text-slate-500">None yet</li>}
              {items.map((i) => {
                const parent = kind === "department" ? departments.find((d) => d.id === (i as { parentId?: string | null }).parentId) : undefined;
                return <li key={i.id}><span className="font-mono text-xs text-slate-500">{i.code}</span> {i.name}{parent && <span className="text-xs text-slate-500"> · under {parent.code}</span>}</li>;
              })}
            </ul>
            {dims && !ro && (
              <form action={saveDimensionAction} className="flex gap-2">
                <input type="hidden" name="kind" value={kind} />
                <input name="code" placeholder="Code" required className="input w-20" />
                <input name="name" placeholder="Name" required className="input" />
                {kind === "department" && departments.length > 0 && (
                  <select name="parentId" className="input w-28" aria-label="Parent department"><option value="">Top level</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}</select>
                )}
                <SubmitButton className="btn-secondary">Add</SubmitButton>
              </form>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
