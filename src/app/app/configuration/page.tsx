import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { ACCOUNT_ROLES, getPolicy } from "@/lib/policies";
import { DOC_TYPES } from "@/lib/services/approvals";
import { Card, Field, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { savePoliciesAction } from "../enterprise-actions";

export const metadata = { title: "Configuration engine" };

export default async function Configuration({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("policies.manage");
  const tid = ctx.tenant.id;
  const [rules, roles, accounts, map, payroll, docs] = await Promise.all([
    db.approvalRule.findMany({ where: { tenantId: tid, active: true }, orderBy: [{ docType: "asc" }, { level: "asc" }, { minAmount: "asc" }] }),
    db.role.findMany({ where: { tenantId: tid }, orderBy: { name: "asc" } }),
    db.account.findMany({ where: { tenantId: tid, isActive: true, isPostable: true }, orderBy: { code: "asc" } }),
    getPolicy(tid, "accounts"), getPolicy(tid, "payroll"), getPolicy(tid, "documents"),
  ]);
  const roleName = new Map(roles.map((r) => [r.id, r.name]));
  const ro = ctx.access.level !== "FULL";
  const pct = (bp: number) => String(bp / 100);
  return (
    <>
      <PageHeader title="Configuration engine" subtitle="Business rules held as company configuration rather than code: who approves what, which accounts each module posts to, and statutory rates. A new organisation is deployed by changing these settings." />
      <Flash searchParams={searchParams} />
      <fieldset disabled={ro} className="space-y-8">
        <Card title="Approval matrix" actions={<Link href="/app/configuration/approvals" className="btn-primary btn-sm">Set up approval chains</Link>}>
          <p className="text-sm text-slate-600">Who approves each service, in which order and from what amount, with optional department-specific chains and named approvers.</p>
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(DOC_TYPES).map(([k, v]) => {
              const rs = rules.filter((r) => r.docType === k);
              const levels = new Set(rs.map((r) => r.level)).size;
              const deptChains = new Set(rs.filter((r) => r.departmentId).map((r) => r.departmentId)).size;
              return (
                <Link key={k} href={`/app/configuration/approvals?service=${k}`} className="rounded-md border border-slate-200 p-3 hover:border-brand-600">
                  <div className="text-sm font-medium">{v}</div>
                  <div className="text-xs text-slate-500">{rs.length === 0 ? "No approval" : `${levels} level${levels === 1 ? "" : "s"}${deptChains ? ` · ${deptChains} department chain${deptChains === 1 ? "" : "s"}` : ""} · ${rs.map((r) => roleName.get(r.roleId)).filter((x, i, arr) => x && arr.indexOf(x) === i).slice(0, 2).join(", ")}`}</div>
                </Link>
              );
            })}
          </div>
        </Card>

        <form action={savePoliciesAction}>
          <input type="hidden" name="section" value="accounts" />
          <Card title="Account mappings (transaction rules for each module)">
            <datalist id="acct-codes">{accounts.map((a) => <option key={a.id} value={a.code}>{a.name}</option>)}</datalist>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(ACCOUNT_ROLES).map(([k, v]) => {
                const a = accounts.find((x) => x.code === map[k as keyof typeof map]);
                return <Field key={k} label={v.label} hint={a ? a.name : "Not an active postable account"}><input name={`acct:${k}`} list="acct-codes" defaultValue={map[k as keyof typeof map]} className="input" /></Field>;
              })}
            </div>
            <div className="mt-4"><SubmitButton>Save mappings</SubmitButton></div>
          </Card>
        </form>

        <div className="grid gap-6 lg:grid-cols-2">
          <form action={savePoliciesAction}>
            <input type="hidden" name="section" value="payroll" />
            <Card title="Payroll statutory policy">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Employee pension %"><input name="pensionEmployee" defaultValue={pct(payroll.pensionEmployeeBp)} className="input" /></Field>
                <Field label="Employer pension %"><input name="pensionEmployer" defaultValue={pct(payroll.pensionEmployerBp)} className="input" /></Field>
                <Field label="NHF % of basic"><input name="nhf" defaultValue={pct(payroll.nhfBp)} className="input" /></Field>
                <Field label="Rent relief % of rent"><input name="rentRelief" defaultValue={pct(payroll.rentReliefBp)} className="input" /></Field>
                <Field label="Rent relief cap (annual)" className="col-span-2"><input name="rentReliefCap" defaultValue={payroll.rentReliefCap} className="input" /></Field>
                <Field label="Annual PAYE bands: width, rate %" hint='One band per line, lowest first; the last is "rest".' className="col-span-2">
                  <textarea name="bands" rows={6} className="input font-mono text-xs" defaultValue={payroll.bands.map((b) => `${b.width ?? "rest"}, ${b.rateBp / 100}%`).join("\n")} />
                </Field>
              </div>
              <p className="mt-2 text-xs text-slate-500">Defaults follow the Nigeria Tax Act 2025 bands effective 1 January 2026 and Pension Reform Act minimums. Confirm with your tax advisers.</p>
              <div className="mt-3"><SubmitButton>Save payroll policy</SubmitButton></div>
            </Card>
          </form>
          <form action={savePoliciesAction}>
            <input type="hidden" name="section" value="documents" />
            <Card title="Invoices and bills">
              <div className="grid grid-cols-3 gap-3">
                <Field label="Default VAT %"><input name="vat" defaultValue={pct(docs.vatRateBp)} className="input" /></Field>
                <Field label="Invoice terms (days)"><input name="invoiceTermsDays" defaultValue={docs.invoiceTermsDays} className="input" /></Field>
                <Field label="Bill terms (days)"><input name="billTermsDays" defaultValue={docs.billTermsDays} className="input" /></Field>
              </div>
              <div className="mt-3"><SubmitButton>Save</SubmitButton></div>
            </Card>
          </form>
        </div>
      </fieldset>
    </>
  );
}
