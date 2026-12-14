import Link from "next/link";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { Card, PageHeader, fmtDateTime, sp, type SearchParams } from "@/components/ui";

export const metadata = { title: "Audit trail" };
const PAGE = 100;

export default async function Audit({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("audit.view");
  const p = await searchParams;
  const page = Math.max(1, Number(sp(p.page)) || 1);
  const action = sp(p.action);
  const where = { tenantId: ctx.tenant.id, ...(action ? { action: { startsWith: action } } : {}) };
  const [rows, count] = await Promise.all([
    db.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE }),
    db.auditLog.count({ where }),
  ]);
  return (
    <>
      <PageHeader title="Audit trail" subtitle="Append-only record of every financial and administrative action. Records cannot be edited or deleted." />
      <form className="no-print mb-4 flex gap-2">
        <select name="action" defaultValue={action} className="input w-64">
          <option value="">All activity</option>
          <option value="journal">Journals</option><option value="account">Chart of accounts</option><option value="period">Periods</option>
          <option value="user">Users & sign-ins</option><option value="role">Roles</option><option value="company">Company settings</option>
          <option value="billing">Billing</option><option value="report">Report exports</option>
        </select>
        <button className="btn-secondary">Filter</button>
      </form>
      <Card pad={false}>
        <table className="table">
          <thead><tr><th>When</th><th>User</th><th>Action</th><th>Record</th><th>Details</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{fmtDateTime(r.createdAt)}</td>
                <td>{r.userName ?? "System"}</td>
                <td className="font-mono text-xs">{r.action}</td>
                <td>{r.entityType === "JournalEntry" && r.entityId ? <Link className="link" href={`/app/journals/${r.entityId}`}>Journal</Link> : r.entityType}</td>
                <td className="max-w-md truncate font-mono text-xs text-slate-500" title={r.details ? JSON.stringify(r.details) : ""}>{r.details ? JSON.stringify(r.details) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <div className="mt-4 flex gap-3 text-sm">
        {page > 1 && <Link className="btn-secondary btn-sm" href={`?action=${action}&page=${page - 1}`}>← Newer</Link>}
        {page * PAGE < count && <Link className="btn-secondary btn-sm" href={`?action=${action}&page=${page + 1}`}>Older →</Link>}
      </div>
    </>
  );
}
