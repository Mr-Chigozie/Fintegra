import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { can, requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { SOURCE_LABELS } from "@/lib/reference";
import { Card, Empty, Flash, PageHeader, StatusBadge, fmtDate, sp, type SearchParams } from "@/components/ui";

export const metadata = { title: "Journal entries" };
const PAGE = 50;

export default async function Journals({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const p = await searchParams;
  const status = sp(p.status);
  const q = sp(p.q);
  const page = Math.max(1, Number(sp(p.page)) || 1);
  const where: Prisma.JournalEntryWhereInput = {
    tenantId: ctx.tenant.id,
    ...(["DRAFT", "PENDING_APPROVAL", "POSTED"].includes(status) ? { status: status as "POSTED" } : {}),
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }, { reference: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const [rows, count] = await Promise.all([
    db.journalEntry.findMany({ where, orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (page - 1) * PAGE, take: PAGE }),
    db.journalEntry.count({ where }),
  ]);
  const cur = ctx.tenant.baseCurrency;
  const qs = (extra: Record<string, string>) => "?" + new URLSearchParams({ ...(status && { status }), ...(q && { q }), ...extra }).toString();

  return (
    <>
      <PageHeader
        title="Journal entries"
        subtitle="Every transaction is recorded as a balanced double entry. Posted entries cannot be edited, only reversed."
        actions={can(ctx, "journal.create") && ctx.access.level === "FULL" ? <Link href="/app/journals/new" className="btn-primary">New journal entry</Link> : null}
      />
      <Flash searchParams={searchParams} />
      <form className="no-print mb-4 flex flex-wrap gap-2">
        <input name="q" defaultValue={q} placeholder="Search number, narration or reference" className="input max-w-sm" />
        <select name="status" defaultValue={status} className="input w-48">
          <option value="">All statuses</option><option value="DRAFT">Draft</option><option value="PENDING_APPROVAL">Pending approval</option><option value="POSTED">Posted</option>
        </select>
        <button className="btn-secondary">Filter</button>
      </form>
      <Card pad={false}>
        {rows.length === 0 ? <Empty>No journal entries match.</Empty> : (
          <table className="table">
            <thead><tr><th>Date</th><th>Number</th><th>Type</th><th>Reference</th><th>Narration</th><th>Status</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {rows.map((j) => (
                <tr key={j.id}>
                  <td className="whitespace-nowrap">{fmtDate(j.date)}</td>
                  <td className="whitespace-nowrap"><Link href={`/app/journals/${j.id}`} className="link">{j.number}</Link></td>
                  <td className="text-slate-500">{SOURCE_LABELS[j.source]}</td>
                  <td className="text-slate-500">{j.reference}</td>
                  <td className="max-w-md truncate">{j.description}</td>
                  <td><StatusBadge status={j.status} /></td>
                  <td className="num">{formatMoney(toMinor(j.totalDebit), cur)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {count > PAGE && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={qs({ page: String(page - 1) })} className="btn-secondary btn-sm">← Previous</Link>}
          <span className="text-slate-500">Page {page} of {Math.ceil(count / PAGE)}</span>
          {page * PAGE < count && <Link href={qs({ page: String(page + 1) })} className="btn-secondary btn-sm">Next →</Link>}
        </div>
      )}
    </>
  );
}
