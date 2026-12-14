import Link from "next/link";
import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { accessFor } from "@/lib/subscription";
import { Card, Flash, PageHeader, StatusBadge, fmtDate, sp, type SearchParams } from "@/components/ui";

export const metadata = { title: "Companies" };

export default async function Tenants({ searchParams }: { searchParams: SearchParams }) {
  const admin = await requirePlatformUser();
  const p = await searchParams;
  const q = sp(p.q);
  const access = sp(p.access);
  const tenants = await db.tenant.findMany({
    where: q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { slug: { contains: q.toLowerCase() } }] } : undefined,
    include: { subscription: { include: { plan: true } }, _count: { select: { users: true, branches: true } } },
    orderBy: { name: "asc" },
  });
  const rows = tenants.map((t) => ({ t, a: accessFor(t.subscription, t.status) })).filter(({ a }) => !access || a.level === access);
  return (
    <>
      <PageHeader title="Companies & licences" subtitle={`${rows.length} shown`} actions={admin.role === "SUPER_ADMIN" ? <Link href="/admin/tenants/new" className="btn-primary">New company</Link> : null} />
      <Flash searchParams={searchParams} />
      <form className="mb-4 flex gap-2">
        <input name="q" defaultValue={q} placeholder="Search name or code" className="input max-w-xs" />
        <select name="access" defaultValue={access} className="input w-44"><option value="">Any access</option><option value="FULL">Full</option><option value="READ_ONLY">Read-only</option><option value="BLOCKED">Blocked</option></select>
        <button className="btn-secondary">Filter</button>
      </form>
      <Card pad={false}>
        <table className="table">
          <thead><tr><th>Company</th><th>Code</th><th>Plan / licensed modules</th><th>Subscription</th><th>Access</th><th>Paid / trial until</th><th>Users</th><th>Branches</th></tr></thead>
          <tbody>
            {rows.map(({ t, a }) => (
              <tr key={t.id}>
                <td><Link href={`/admin/tenants/${t.id}`} className="link">{t.name}</Link></td>
                <td className="font-mono text-xs">{t.slug}</td>
                <td>{t.subscription?.plan.name ?? "—"}{t.subscription && <div className="text-xs text-slate-500">{new Set([...t.subscription.plan.modules, ...t.subscription.extraModules]).size} modules</div>}</td>
                <td><StatusBadge status={t.subscription?.status ?? "NONE"} /></td>
                <td><StatusBadge status={a.level} /></td>
                <td>{fmtDate(a.expiresAt)}</td>
                <td>{t._count.users}{t.subscription ? ` / ${t.subscription.maxUsersOverride ?? t.subscription.plan.maxUsers ?? "∞"}` : ""}</td>
                <td>{t._count.branches}{t.subscription ? ` / ${t.subscription.maxBranchesOverride ?? t.subscription.plan.maxBranches ?? "∞"}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
