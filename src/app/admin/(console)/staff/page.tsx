import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { Card, Flash, PageHeader, fmtDateTime, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { saveStaffAction } from "../actions";

export const metadata = { title: "Platform staff" };
const ROLES = [["SUPER_ADMIN", "Super admin — everything"], ["BILLING", "Billing — subscriptions & payments"], ["SUPPORT", "Support — read-only"]];

export default async function Staff({ searchParams }: { searchParams: SearchParams }) {
  await requirePlatformUser(["SUPER_ADMIN"]);
  const staff = await db.platformUser.findMany({ orderBy: { name: "asc" } });
  return (
    <>
      <PageHeader title="Platform staff" subtitle="People in your company who operate the SaaS. They have no access to customer ledgers." />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2" pad={false}>
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Last sign-in</th><th /></tr></thead>
            <tbody>
              {staff.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td><td>{u.email}</td>
                  <td colSpan={3} className="p-0">
                    <form action={saveStaffAction} className="flex items-center gap-2 px-3 py-2">
                      <input type="hidden" name="id" value={u.id} />
                      <select name="role" defaultValue={u.role} className="input py-1 text-xs">{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                      <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="active" defaultChecked={u.active} /> Active</label>
                      <span className="text-xs text-slate-400">{fmtDateTime(u.lastLoginAt)}</span>
                      <SubmitButton className="btn-secondary btn-sm">Save</SubmitButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Add staff member">
          <form action={saveStaffAction} className="space-y-3">
            <label className="block"><span className="label">Name</span><input name="name" required className="input" /></label>
            <label className="block"><span className="label">Email</span><input name="email" type="email" required className="input" /></label>
            <label className="block"><span className="label">Role</span><select name="role" className="input">{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="block"><span className="label">Temporary password</span><input name="password" type="password" required minLength={10} className="input" autoComplete="new-password" /></label>
            <SubmitButton>Add</SubmitButton>
          </form>
        </Card>
      </div>
    </>
  );
}
