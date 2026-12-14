import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { ACCOUNT_ROLES, getPolicy } from "@/lib/policies";
import { DOC_TYPES } from "@/lib/services/approvals";
import { Card, Empty, Field, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { approvalRuleAction, savePoliciesAction } from "../enterprise-actions";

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
        <Card title="Approval matrix" pad={false}>
          <p className="px-4 pt-3 text-sm text-slate-600">Each rule applies from its minimum amount. Within a level, the rule with the highest threshold that the amount reaches decides the role, so larger amounts escalate. Approvers must hold the <i>Act on approval-matrix steps</i> permission and cannot approve their own documents.</p>
          {rules.length === 0 ? <Empty>No rules: documents post as soon as they are submitted.</Empty> : (
            <table className="table mt-3">
              <thead><tr><th>Document</th><th>Level</th><th className="text-right">From amount</th><th>Approver role</th><th /></tr></thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.id}><td>{DOC_TYPES[r.docType as keyof typeof DOC_TYPES] ?? r.docType}</td><td>{r.level}</td><td className="num">{formatMoney(toMinor(r.minAmount), ctx.tenant.baseCurrency)}</td><td>{roleName.get(r.roleId) ?? "?"}</td>
                    <td><form action={approvalRuleAction}><input type="hidden" name="intent" value="delete" /><input type="hidden" name="id" value={r.id} /><SubmitButton className="btn-ghost btn-sm">Remove</SubmitButton></form></td></tr>
                ))}
              </tbody>
            </table>
          )}
          <form action={approvalRuleAction} className="grid gap-2 border-t border-slate-200 p-4 sm:grid-cols-5">
            <select name="docType" className="input">{Object.entries(DOC_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input name="level" type="number" min={1} max={9} defaultValue={1} className="input" aria-label="Level" />
            <input name="minAmount" placeholder="From amount" defaultValue="0" className="input text-right" />
            <select name="roleId" className="input">{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
            <SubmitButton className="btn-secondary">Add rule</SubmitButton>
          </form>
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
