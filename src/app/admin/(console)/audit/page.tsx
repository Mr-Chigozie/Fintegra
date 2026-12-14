import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { Card, PageHeader, fmtDateTime } from "@/components/ui";

export const metadata = { title: "Platform audit log" };

export default async function PlatformAudit() {
  await requirePlatformUser(["SUPER_ADMIN"]);
  const rows = await db.platformAuditLog.findMany({ include: { actor: true }, orderBy: { createdAt: "desc" }, take: 300 });
  return (
    <>
      <PageHeader title="Platform audit log" subtitle="Every administrator action, including subscription and price changes. Append-only." />
      <Card pad={false}>
        <table className="table">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{fmtDateTime(r.createdAt)}</td>
                <td>{r.actor?.name ?? "Self-service"}</td>
                <td className="font-mono text-xs">{r.action}</td>
                <td className="text-xs">{r.targetType} {r.targetId?.slice(-8)}</td>
                <td className="max-w-lg truncate font-mono text-xs text-slate-500" title={r.details ? JSON.stringify(r.details) : ""}>{r.details ? JSON.stringify(r.details) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
