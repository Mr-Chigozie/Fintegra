import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { PERMISSIONS, effectivePermissions, type Permission } from "@/lib/permissions";
import { Badge, Card, Flash, PageHeader, fmtDateTime, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { duplicateRoleAction, saveRoleAction, saveUserAction } from "../actions";

export const metadata = { title: "Users & roles" };

export default async function Users({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("users.manage");
  const [users, roles] = await Promise.all([
    db.user.findMany({ where: { tenantId: ctx.tenant.id }, include: { role: true }, orderBy: { name: "asc" } }),
    db.role.findMany({ where: { tenantId: ctx.tenant.id }, orderBy: [{ isSystem: "desc" }, { name: "asc" }] }),
  ]);
  const active = users.filter((u) => u.active).length;
  const ro = ctx.access.level !== "FULL";
  return (
    <>
      <PageHeader title="Users & roles" subtitle={`${active} active user(s)${ctx.maxUsers !== null ? ` of ${ctx.maxUsers} allowed by your plan` : ""}`} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Users" className="lg:col-span-2" pad={false}>
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Last sign-in</th><th /></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td colSpan={5} className="p-0">
                    <form action={saveUserAction} className="grid grid-cols-[1fr_1fr_1fr_auto_auto] items-center gap-2 px-3 py-2">
                      <input type="hidden" name="id" value={u.id} />
                      <input name="name" defaultValue={u.name} className="input" disabled={ro} aria-label="Name" />
                      <span className="truncate text-sm text-slate-600">{u.email}</span>
                      <select name="roleId" defaultValue={u.roleId} className="input" disabled={ro} aria-label="Role">{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
                      <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="active" defaultChecked={u.active} disabled={ro} /> Active
                        <span className="ml-2 text-slate-400">{fmtDateTime(u.lastLoginAt)}</span></label>
                      {!ro && <SubmitButton className="btn-secondary btn-sm">Save</SubmitButton>}
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        {!ro && (
          <Card title="Add user">
            <form action={saveUserAction} className="space-y-3">
              <label className="block"><span className="label">Name</span><input name="name" required className="input" /></label>
              <label className="block"><span className="label">Email</span><input name="email" type="email" required className="input" /></label>
              <label className="block"><span className="label">Role</span><select name="roleId" className="input">{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
              <label className="block"><span className="label">Temporary password</span><input name="password" type="password" required minLength={10} className="input" autoComplete="new-password" /></label>
              <SubmitButton>Add user</SubmitButton>
            </form>
          </Card>
        )}
      </div>

      <h2 className="mb-3 mt-10 text-lg font-semibold">Roles and permissions</h2>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {roles.map((r) => <RoleCard key={r.id} role={{ ...r, permissions: effectivePermissions(r) }} readOnly={ro || r.isSystem} canCopy={!ro} />)}
        {!ro && <RoleCard role={null} readOnly={false} />}
      </div>
    </>
  );
}

function RoleCard({ role, readOnly, canCopy = false }: { role: { id: string; name: string; description: string | null; permissions: string[]; isSystem: boolean } | null; readOnly: boolean; canCopy?: boolean }) {
  return (
    <Card title={role ? role.name : "New custom role"} actions={role ? (
      <span className="flex items-center gap-2">
        {role.isSystem && <Badge>system</Badge>}
        {canCopy && <form action={duplicateRoleAction}><input type="hidden" name="id" value={role.id} /><SubmitButton className="btn-ghost btn-sm">Duplicate</SubmitButton></form>}
      </span>
    ) : null}>
      <form action={saveRoleAction} className="space-y-2">
        {role && <input type="hidden" name="id" value={role.id} />}
        {!role || !role.isSystem ? <input name="name" defaultValue={role?.name} placeholder="Role name" required className="input" disabled={readOnly} /> : <input type="hidden" name="name" value={role.name} />}
        {role?.description && <p className="text-xs text-slate-500">{role.description}</p>}
        {role?.isSystem && <p className="text-xs text-slate-500">Built-in roles stay in step with product updates and can't be edited. Use Duplicate to make an editable copy.</p>}
        <div className="space-y-1">
          {(Object.entries(PERMISSIONS) as [Permission, string][]).map(([p, label]) => (
            <label key={p} className="flex items-start gap-2 text-xs">
              <input type="checkbox" name={`perm:${p}`} defaultChecked={role?.permissions.includes(p)} disabled={readOnly} className="mt-0.5" /> {label}
            </label>
          ))}
        </div>
        {!readOnly && <SubmitButton className="btn-secondary btn-sm">{role ? "Save role" : "Create role"}</SubmitButton>}
      </form>
    </Card>
  );
}
