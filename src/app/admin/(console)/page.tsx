import Link from "next/link";
import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { accessFor } from "@/lib/subscription";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { Card, Flash, PageHeader, Stat, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";

export const metadata = { title: "Platform overview" };

export default async function AdminOverview({ searchParams }: { searchParams: SearchParams }) {
  await requirePlatformUser();
  const [tenants, pending, outstanding] = await Promise.all([
    db.tenant.findMany({ include: { subscription: { include: { plan: true } }, _count: { select: { users: true } } }, orderBy: { createdAt: "desc" } }),
    db.subscriptionPayment.count({ where: { status: "PENDING" } }),
    db.subscriptionInvoice.findMany({ where: { status: "ISSUED" } }),
  ]);
  const now = new Date();
  const levels = tenants.map((t) => ({ t, a: accessFor(t.subscription, t.status, now) }));
  const count = (f: (x: (typeof levels)[number]) => boolean) => levels.filter(f).length;

  // Monthly recurring revenue from paying subscriptions, normalised to one month
  const months = { MONTHLY: 1n, QUARTERLY: 3n, ANNUAL: 12n } as const;
  const mrr = tenants.reduce((t, x) => {
    const s = x.subscription;
    if (!s || s.status !== "ACTIVE") return t;
    const price = toMinor(s.price);
    return t + (price - (price * toMinor(s.discountPct)) / 10000n) / months[s.billingCycle];
  }, 0n);
  const outstandingTotal = outstanding.reduce((t, i) => t + toMinor(i.amount), 0n);
  const expiringSoon = levels.filter(({ a }) => a.level === "FULL" && a.daysLeft !== null && a.daysLeft <= 7).slice(0, 10);

  return (
    <>
      <PageHeader title="Platform overview" subtitle="Commercial control centre. Customer ledgers are not accessible from this console." />
      <Flash searchParams={searchParams} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Companies" value={String(tenants.length)} href="/admin/tenants" />
        <Stat label="Paying" value={String(count(({ t }) => t.subscription?.status === "ACTIVE"))} hint={`${count(({ t }) => t.subscription?.status === "TRIAL")} on trial`} />
        <Stat label="MRR" value={formatMoney(mrr, "NGN")} hint="Active subscriptions, monthly equivalent" tone="good" />
        <Stat label="Payments to verify" value={String(pending)} href="/admin/payments" tone={pending ? "bad" : "default"} />
        <Stat label="Read-only (lapsed)" value={String(count(({ a }) => a.level === "READ_ONLY"))} href="/admin/tenants?access=READ_ONLY" />
        <Stat label="Suspended" value={String(count(({ a }) => a.level === "BLOCKED"))} href="/admin/tenants?access=BLOCKED" />
        <Stat label="Outstanding invoices" value={String(outstanding.length)} hint={formatMoney(outstandingTotal, "NGN")} />
        <Stat label="Total users" value={String(tenants.reduce((t, x) => t + x._count.users, 0))} />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Newest companies" pad={false}>
          <table className="table">
            <tbody>
              {tenants.slice(0, 8).map((t) => (
                <tr key={t.id}><td><Link href={`/admin/tenants/${t.id}`} className="link">{t.name}</Link></td><td>{t.subscription?.plan.name}</td><td><StatusBadge status={t.subscription?.status ?? "NONE"} /></td><td>{fmtDate(t.createdAt)}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Expiring within 7 days" pad={false}>
          <table className="table">
            <tbody>
              {expiringSoon.length === 0 && <tr><td className="text-slate-500">None</td></tr>}
              {expiringSoon.map(({ t, a }) => (
                <tr key={t.id}><td><Link href={`/admin/tenants/${t.id}`} className="link">{t.name}</Link></td><td><StatusBadge status={t.subscription?.status ?? ""} /></td><td>{fmtDate(a.expiresAt)}</td><td>{a.daysLeft} day(s)</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
