import { db } from "@/lib/db";
import { can, requireTenant } from "@/lib/context";
import { Card, Flash, PageHeader, StatusBadge, fmtDate, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { periodAction } from "../actions";

export const metadata = { title: "Periods & year end" };

export default async function Periods({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const years = await db.fiscalYear.findMany({
    where: { tenantId: ctx.tenant.id }, orderBy: { startDate: "desc" },
    include: { periods: { orderBy: { startDate: "asc" }, include: { _count: { select: { journals: true } } } } },
  });
  const manage = can(ctx, "periods.manage") && ctx.access.level === "FULL";
  const Btn = ({ intent, id, label, cls = "btn-secondary btn-sm", confirm }: { intent: string; id?: string; label: string; cls?: string; confirm?: string }) => (
    <form action={periodAction} className="inline">
      <input type="hidden" name="intent" value={intent} />{id && <input type="hidden" name="id" value={id} />}
      <SubmitButton className={cls} confirm={confirm}>{label}</SubmitButton>
    </form>
  );
  return (
    <>
      <PageHeader
        title="Periods & year end"
        subtitle="Lock a month once it has been reviewed to stop further postings. Closing a year transfers profit or loss to retained earnings and permanently closes its periods."
        actions={manage ? <><Btn intent="prior-year" label="Add prior year" cls="btn-secondary" /><Btn intent="next-year" label="Add next year" cls="btn-secondary" /></> : null}
      />
      <Flash searchParams={searchParams} />
      <div className="space-y-6">
        {years.map((fy) => (
          <Card key={fy.id} title={`${fy.name} · ${fmtDate(fy.startDate)} – ${fmtDate(fy.endDate)}`}
            actions={<div className="flex items-center gap-2"><StatusBadge status={fy.status} />{manage && fy.status !== "CLOSED" && <Btn intent="close-year" id={fy.id} label="Close year" cls="btn-danger btn-sm" confirm={`Close ${fy.name}? A closing entry will be posted and all its periods closed permanently.`} />}</div>}
            pad={false}>
            <table className="table">
              <thead><tr><th>Period</th><th>From</th><th>To</th><th>Journals</th><th>Status</th><th /></tr></thead>
              <tbody>
                {fy.periods.map((p) => (
                  <tr key={p.id}>
                    <td className="font-medium">{p.name}</td>
                    <td>{fmtDate(p.startDate)}</td><td>{fmtDate(p.endDate)}</td>
                    <td>{p._count.journals}</td>
                    <td><StatusBadge status={p.status} /></td>
                    <td className="text-right">
                      {manage && p.status === "OPEN" && <Btn intent="lock" id={p.id} label="Lock" />}
                      {manage && p.status === "LOCKED" && <Btn intent="unlock" id={p.id} label="Reopen" />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ))}
      </div>
    </>
  );
}
