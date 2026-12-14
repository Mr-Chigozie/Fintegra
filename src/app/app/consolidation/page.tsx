import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { Badge, Card, Empty, Field, Flash, PageHeader, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { createGroupAction, membershipAction } from "../v3-actions";

export const metadata = { title: "Group consolidation" };

export default async function Consolidation({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const tid = ctx.tenant.id;
  const canManage = ctx.permissions.has("consolidation.manage") && ctx.modules.has("consolidation");
  const canDecide = ctx.permissions.has("settings.manage") && ctx.access.level === "FULL";
  const [groups, memberships] = await Promise.all([
    canManage ? db.consolidationGroup.findMany({ where: { tenantId: tid }, include: { members: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
    db.consolidationMember.findMany({ where: { memberTenantId: tid, status: { in: ["INVITED", "ACTIVE"] } }, include: { group: { include: { tenant: true } } }, orderBy: { createdAt: "desc" } }),
  ]);
  if (!canManage && memberships.length === 0) {
    return <><PageHeader title="Group consolidation" />{ctx.modules.has("consolidation") ? <Card><p className="text-sm text-slate-600">You do not have permission to manage consolidation groups.</p></Card> : <ModuleOff module="consolidation" />}</>;
  }
  return (
    <>
      <PageHeader title="Group consolidation" subtitle="Combine the ledgers of several companies on this platform into consolidated statements, with currency translation, intercompany elimination, non-controlling interests and top-side adjustments." />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {canManage && (
            <Card title="Groups this company consolidates" pad={false}>
              {groups.length === 0 ? <Empty>No groups yet. Create one, then invite each subsidiary by its company code.</Empty> : (
                <table className="table">
                  <thead><tr><th>Group</th><th>Currency</th><th className="text-right">Active subsidiaries</th><th className="text-right">Pending invitations</th></tr></thead>
                  <tbody>
                    {groups.map((g) => (
                      <tr key={g.id}><td><Link className="link" href={`/app/consolidation/${g.id}`}>{g.name}</Link></td><td>{g.currency}</td>
                        <td className="num">{g.members.filter((m) => m.status === "ACTIVE").length}</td><td className="num">{g.members.filter((m) => m.status === "INVITED").length}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          )}
          <Card title="Groups that include this company" pad={false}>
            {memberships.length === 0 ? <Empty>This company is not part of any other company&apos;s group.</Empty> : (
              <table className="table">
                <thead><tr><th>Group</th><th>Parent</th><th className="text-right">Ownership</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {memberships.map((m) => (
                    <tr key={m.id}>
                      <td>{m.group.name}</td><td>{m.group.tenant.name}</td><td className="num">{m.ownershipBp / 100}%</td>
                      <td>{m.status === "INVITED" ? <Badge color="amber">Invited {fmtDate(m.createdAt)}</Badge> : <Badge color="green">Member</Badge>}</td>
                      <td className="text-right">
                        {canDecide && (m.status === "INVITED" ? (
                          <div className="flex justify-end gap-2">
                            <form action={membershipAction}><input type="hidden" name="memberId" value={m.id} /><input type="hidden" name="decision" value="ACCEPT" /><SubmitButton className="btn-primary btn-sm">Accept</SubmitButton></form>
                            <form action={membershipAction}><input type="hidden" name="memberId" value={m.id} /><input type="hidden" name="decision" value="DECLINE" /><SubmitButton className="btn-secondary btn-sm">Decline</SubmitButton></form>
                          </div>
                        ) : (
                          <form action={membershipAction}><input type="hidden" name="memberId" value={m.id} /><input type="hidden" name="decision" value="LEAVE" /><SubmitButton className="btn-secondary btn-sm">Leave group</SubmitButton></form>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="p-4 text-xs text-slate-500">Accepting lets the parent company read this company&apos;s posted ledger balances for its consolidated reports. It cannot see documents or change anything here. Only an administrator can accept, decline or leave.</p>
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="This company's code">
            <p className="font-mono text-lg">{ctx.tenant.slug}</p>
            <p className="mt-1 text-xs text-slate-500">Give this code to a parent company so it can invite this company into its group.</p>
          </Card>
          {canManage && ctx.access.level === "FULL" && (
            <Card title="New group">
              <form action={createGroupAction} className="space-y-3">
                <Field label="Name"><input name="name" required className="input" placeholder="Acme Group" /></Field>
                <Field label="Presentation currency"><input name="currency" defaultValue={ctx.tenant.baseCurrency} maxLength={3} className="input uppercase" /></Field>
                <Field label="Intercompany account codes" hint="Balances on these codes are eliminated, e.g. 1150, 2150 (comma separated). Use the same codes in every company."><input name="eliminationCodes" className="input" /></Field>
                <SubmitButton>Create group</SubmitButton>
              </form>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
