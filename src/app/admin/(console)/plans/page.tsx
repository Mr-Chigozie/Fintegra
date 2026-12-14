import Link from "next/link";
import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { Badge, Card, Flash, PageHeader, type SearchParams } from "@/components/ui";

export const metadata = { title: "Plans & pricing" };

export default async function Plans({ searchParams }: { searchParams: SearchParams }) {
  const admin = await requirePlatformUser();
  const plans = await db.plan.findMany({ orderBy: { sortOrder: "asc" }, include: { _count: { select: { subscriptions: true } } } });
  const m = (v: { toString(): string }, c: string) => formatMoney(toMinor(v), c);
  return (
    <>
      <PageHeader title="Plans & pricing" subtitle="Set rates, limits and included modules. Changes apply to new subscriptions and plan changes; existing contracts keep their agreed price."
        actions={admin.role === "SUPER_ADMIN" ? <Link href="/admin/plans/new" className="btn-primary">New plan</Link> : null} />
      <Flash searchParams={searchParams} />
      <Card pad={false}>
        <table className="table">
          <thead><tr><th>Plan</th><th className="text-right">Monthly</th><th className="text-right">Quarterly</th><th className="text-right">Annual</th><th>Users</th><th>Branches</th><th>Trial</th><th>Subscribers</th><th /></tr></thead>
          <tbody>
            {plans.map((p) => (
              <tr key={p.id} className={p.isActive ? "" : "opacity-50"}>
                <td>
                  {admin.role === "SUPER_ADMIN" ? <Link href={`/admin/plans/${p.id}`} className="link font-medium">{p.name}</Link> : p.name}
                  <div className="text-xs text-slate-500">{p.code} · {p.modules.length} modules</div>
                </td>
                <td className="num">{p.isCustom ? "Custom" : m(p.monthlyPrice, p.currency)}</td>
                <td className="num">{p.isCustom ? "—" : m(p.quarterlyPrice, p.currency)}</td>
                <td className="num">{p.isCustom ? "—" : m(p.annualPrice, p.currency)}</td>
                <td>{p.maxUsers ?? "∞"}</td><td>{p.maxBranches ?? "∞"}</td><td>{p.trialDays} days</td>
                <td>{p._count.subscriptions}</td>
                <td className="space-x-1">{!p.isPublic && <Badge>private</Badge>}{!p.isActive && <Badge color="red">inactive</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
