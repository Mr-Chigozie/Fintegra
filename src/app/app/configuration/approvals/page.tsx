import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { requiredLevels } from "@/lib/finance/calc";
import { DOC_TYPES, chainForDepartment, type DocType } from "@/lib/services/approvals";
import { Badge, Card, Empty, Field, Flash, PageHeader, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { approvalRuleAction } from "../../enterprise-actions";

export const metadata = { title: "Approval chains" };

export default async function ApprovalChains({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("policies.manage");
  const tid = ctx.tenant.id;
  const q = await searchParams;
  const service = (sp(q.service) in DOC_TYPES ? sp(q.service) : "BILL") as DocType;
  const back = `/app/configuration/approvals?service=${service}`;
  const [allRules, roles, users, depts] = await Promise.all([
    db.approvalRule.findMany({ where: { tenantId: tid, active: true }, orderBy: [{ level: "asc" }, { minAmount: "asc" }] }),
    db.role.findMany({ where: { tenantId: tid }, orderBy: { name: "asc" } }),
    db.user.findMany({ where: { tenantId: tid, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true, roleId: true } }),
    db.department.findMany({ where: { tenantId: tid }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, parentId: true, active: true } }),
  ]);
  const roleName = new Map(roles.map((r) => [r.id, r.name]));
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const deptById = new Map(depts.map((d) => [d.id, d]));
  const cur = ctx.tenant.baseCurrency;
  const m = (v: bigint) => formatMoney(v, cur);
  const rules = allRules.filter((r) => r.docType === service);
  const chains = [null, ...[...new Set(rules.map((r) => r.departmentId).filter((d): d is string => !!d))]
    .sort((a, b) => (deptById.get(a)?.code ?? "").localeCompare(deptById.get(b)?.code ?? ""))];
  const ro = ctx.access.level !== "FULL";

  // "Who would approve?" tester
  const testAmountRaw = sp(q.amount), testDept = sp(q.dept);
  let test: { chain: string; steps: string[] } | null = null, testError: string | null = null;
  if (testAmountRaw) {
    try {
      const amount = toMinor(testAmountRaw);
      const { rules: chain, departmentId } = await chainForDepartment(db, tid, service, testDept || null);
      const steps = requiredLevels(chain, amount).map((r) => `Level ${r.level}: ${r.approverUserId ? `${userName.get(r.approverUserId) ?? "named approver"} (${roleName.get(r.roleId)})` : `anyone with the ${roleName.get(r.roleId) ?? "?"} role`}`);
      const d = departmentId ? deptById.get(departmentId) : null;
      test = { chain: d ? `${d.code} ${d.name} chain${departmentId !== testDept ? " (inherited from the parent department)" : ""}` : "company-wide chain", steps };
    } catch (e) { testError = (e as Error).message; }
  }

  return (
    <>
      <PageHeader title="Approval chains" subtitle="Choose a service, then set who approves it, in which order and from what amount. Add a chain for a department when it needs different approvers; other departments use the company-wide chain."
        actions={<Link href="/app/configuration" className="btn-secondary">All configuration</Link>} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-4">
        <nav className="space-y-1">
          {Object.entries(DOC_TYPES).map(([k, v]) => {
            const n = allRules.filter((r) => r.docType === k).length;
            return (
              <Link key={k} href={`/app/configuration/approvals?service=${k}`} className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${k === service ? "bg-brand-600 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"}`}>
                <span>{v}</span><span className={`text-xs ${k === service ? "text-emerald-100" : "text-slate-400"}`}>{n ? `${n} rule${n === 1 ? "" : "s"}` : "no approval"}</span>
              </Link>
            );
          })}
          <p className="px-1 pt-3 text-xs text-slate-500">Journals use maker-checker approval, switched on under Organisation settings.</p>
        </nav>

        <div className="space-y-6 lg:col-span-3">
          {chains.map((deptId) => {
            const chainRules = rules.filter((r) => (r.departmentId ?? null) === deptId);
            const d = deptId ? deptById.get(deptId) : null;
            const levels = [...new Set(chainRules.map((r) => r.level))].sort((a, b) => a - b);
            return (
              <Card key={deptId ?? "company"} title={d ? `${d.code} ${d.name}` : "Company-wide chain"} actions={d ? <Badge color="blue">department</Badge> : <Badge>default</Badge>}>
                {deptId === null && chainRules.length === 0 ? <Empty>No approval: {DOC_TYPES[service].toLowerCase()}s post as soon as they are submitted. Add a level below.</Empty> : (
                  <div className="flex flex-wrap items-stretch gap-3">
                    {levels.map((lvl, i) => (
                      <div key={lvl} className="flex items-stretch gap-3">
                        {i > 0 && <span className="self-center text-xl text-slate-300">→</span>}
                        <div className="min-w-56 rounded-lg border border-slate-200 bg-slate-50 p-3">
                          <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">Level {lvl}</p>
                          <ul className="mt-2 space-y-2">
                            {chainRules.filter((r) => r.level === lvl).map((r) => (
                              <li key={r.id} className="flex items-start justify-between gap-3 text-sm">
                                <span>
                                  <span className="text-xs text-slate-500">from {m(toMinor(r.minAmount))}</span><br />
                                  <b>{r.approverUserId ? userName.get(r.approverUserId) ?? "Named approver" : roleName.get(r.roleId) ?? "?"}</b>
                                  {r.approverUserId && <span className="text-xs text-slate-500"> · {roleName.get(r.roleId)}</span>}
                                </span>
                                {!ro && <form action={approvalRuleAction}><input type="hidden" name="intent" value="delete" /><input type="hidden" name="id" value={r.id} /><input type="hidden" name="back" value={back} /><SubmitButton className="btn-ghost btn-sm" confirm="Remove this approval rule?">Remove</SubmitButton></form>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {d && <p className="mt-3 text-xs text-slate-500">Used for items of {d.code} and its sub-departments, instead of the company-wide chain.</p>}
              </Card>
            );
          })}

          <div className="grid gap-6 xl:grid-cols-2">
            {!ro && (
              <Card title={`Add an approval level for ${DOC_TYPES[service].toLowerCase()}s`}>
                <form action={approvalRuleAction} className="space-y-3">
                  <input type="hidden" name="docType" value={service} /><input type="hidden" name="back" value={back} />
                  <Field label="Chain" hint="Company-wide, or a department that needs its own approvers"><select name="departmentId" className="input"><option value="">Company-wide</option>{depts.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}</select></Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Level" hint="1 approves first"><input name="level" type="number" min={1} max={9} defaultValue={Math.min(9, (Math.max(0, ...rules.filter((r) => !r.departmentId).map((r) => r.level)) || 0) + 1)} className="input" /></Field>
                    <Field label="From amount" hint="Applies at or above this"><input name="minAmount" defaultValue="0" className="input text-right" /></Field>
                  </div>
                  <Field label="Approving role"><select name="roleId" className="input">{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
                  <Field label="Named approver (optional)" hint="Only this person may approve. They must hold the role above."><select name="approverUserId" className="input"><option value="">Anyone with the role</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name} · {roleName.get(u.roleId)}</option>)}</select></Field>
                  <SubmitButton>Add level</SubmitButton>
                </form>
                <p className="mt-3 text-xs text-slate-500">Several rules can share a level with different amounts: the highest threshold an item reaches decides who approves, so larger amounts can go to more senior people.</p>
              </Card>
            )}
            <Card title="Who would approve this?">
              <form className="grid gap-3 sm:grid-cols-3">
                <input type="hidden" name="service" value={service} />
                <Field label="Amount"><input name="amount" defaultValue={testAmountRaw} placeholder="2500000" className="input text-right" required /></Field>
                <Field label="Department"><select name="dept" defaultValue={testDept} className="input"><option value="">None</option>{depts.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}</select></Field>
                <div className="flex items-end"><button className="btn-secondary w-full">Check</button></div>
              </form>
              {testError && <p className="mt-3 text-sm text-red-700">{testError}</p>}
              {test && (
                <div className="mt-4 rounded-md bg-slate-50 p-3 text-sm">
                  <p className="text-xs text-slate-500">Uses the {test.chain}.</p>
                  {test.steps.length === 0 ? <p className="mt-1">No approval needed: it posts on submit.</p> : <ol className="mt-1 list-decimal space-y-1 pl-5">{test.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
                  <p className="mt-2 text-xs text-slate-500">The person who prepared or submitted an item can never approve it.</p>
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>
    </>
  );
}
