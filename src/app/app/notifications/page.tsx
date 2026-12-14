import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { mailConfigured } from "@/lib/mail";
import { Badge, Card, Empty, Flash, PageHeader, fmtDateTime, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { notificationAction } from "../notification-actions";

export const metadata = { title: "Notifications" };

const KIND: Record<string, { label: string; color: "amber" | "green" | "red" | "slate" }> = {
  APPROVAL_REQUEST: { label: "Approval needed", color: "amber" },
  APPROVED: { label: "Approved", color: "green" },
  REJECTED: { label: "Returned", color: "red" },
};

export default async function Notifications({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const q = await searchParams;
  const unreadOnly = sp(q.show) === "unread";
  const [items, me, unread] = await Promise.all([
    db.notification.findMany({ where: { userId: ctx.user.id, tenantId: ctx.tenant.id, ...(unreadOnly ? { readAt: null } : {}) }, orderBy: { createdAt: "desc" }, take: 100 }),
    db.user.findUniqueOrThrow({ where: { id: ctx.user.id }, select: { emailAlerts: true, email: true } }),
    db.notification.count({ where: { userId: ctx.user.id, tenantId: ctx.tenant.id, readAt: null } }),
  ]);
  const mail = mailConfigured();
  return (
    <>
      <PageHeader title="Notifications" subtitle="Items waiting for your approval, and decisions on items you prepared or submitted."
        actions={unread > 0 ? <form action={notificationAction}><input type="hidden" name="intent" value="readAll" /><SubmitButton className="btn-secondary">Mark all as read</SubmitButton></form> : undefined} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card title={unreadOnly ? `Unread (${unread})` : "Latest alerts"} pad={false}
            actions={<Link className="link text-sm" href={unreadOnly ? "/app/notifications" : "/app/notifications?show=unread"}>{unreadOnly ? "Show all" : `Show unread only (${unread})`}</Link>}>
            {items.length === 0 ? <Empty>{unreadOnly ? "Nothing unread." : "No alerts yet. You will be alerted when something needs your approval."}</Empty> : (
              <ul className="divide-y divide-slate-100">
                {items.map((n) => {
                  const k = KIND[n.kind] ?? { label: n.kind, color: "slate" as const };
                  return (
                    <li key={n.id} className={n.readAt ? "" : "bg-brand-50/40"}>
                      <a href={`/app/notifications/open/${n.id}`} className="block px-4 py-3 hover:bg-slate-50">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2"><Badge color={k.color}>{k.label}</Badge>{!n.readAt && <span className="h-2 w-2 rounded-full bg-brand-600" aria-label="unread" />}</div>
                          <span className="whitespace-nowrap text-xs text-slate-500">{fmtDateTime(n.createdAt)}</span>
                        </div>
                        <div className={`mt-1 text-sm ${n.readAt ? "text-slate-700" : "font-medium text-slate-900"}`}>{n.title}</div>
                        {n.body && <div className="mt-0.5 text-xs text-slate-500">{n.body}</div>}
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Email alerts">
            <p className="text-sm text-slate-600">{me.emailAlerts ? <>Alerts are also emailed to <b>{me.email}</b>.</> : "Alerts are shown here only."}</p>
            {!mail && <p className="mt-2 text-xs text-amber-700">Email is not configured on this server yet, so alerts are shown here only.</p>}
            <form action={notificationAction} className="mt-3">
              <input type="hidden" name="intent" value="emailAlerts" /><input type="hidden" name="on" value={me.emailAlerts ? "false" : "true"} />
              <SubmitButton className="btn-secondary">{me.emailAlerts ? "Turn off email alerts" : "Turn on email alerts"}</SubmitButton>
            </form>
          </Card>
          <Card title="Who is alerted">
            <ul className="list-disc space-y-1 pl-4 text-xs text-slate-600">
              <li>When an invoice, bill, receipt, payment, budget, pay run or tax remittance is submitted: every user in the role that approves the first level of the approval matrix.</li>
              <li>After each approval: the role for the next level, until the last.</li>
              <li>On final approval or return: the person who prepared and submitted it.</li>
              <li>Journals awaiting approval: users whose role may approve journals.</li>
              <li>The person who prepared an item is never asked to approve it.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
