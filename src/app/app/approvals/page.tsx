import Link from "next/link";
import { requireTenant } from "@/lib/context";
import { formatMoney } from "@/lib/accounting/money";
import { DOC_TYPES, approvalInbox } from "@/lib/services/approvals";
import { pendingApprovals } from "@/lib/reports";
import { Badge, Card, Empty, Flash, PageHeader, fmtDate, type SearchParams } from "@/components/ui";

export const metadata = { title: "Approvals" };

export default async function Approvals({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const [items, journals] = await Promise.all([approvalInbox(ctx.tenant.id, ctx.user.roleId, ctx.user.id), pendingApprovals(ctx.tenant.id)]);
  const mine = items.filter((i) => i.mine);
  const others = items.filter((i) => !i.mine);
  const Table = ({ rows }: { rows: typeof items }) => rows.length === 0 ? <Empty>Nothing here.</Empty> : (
    <table className="table">
      <thead><tr><th>Type</th><th>Document</th><th>Party</th><th>Date</th><th>Level</th><th className="text-right">Amount</th></tr></thead>
      <tbody>
        {rows.map((i) => (
          <tr key={`${i.docType}:${i.id}`}>
            <td><Badge color="blue">{DOC_TYPES[i.docType]}</Badge></td>
            <td><Link className="link" href={i.href}>{i.label}</Link></td>
            <td>{i.party ?? ""}</td><td>{fmtDate(i.date)}</td><td>L{i.level}</td>
            <td className="num">{formatMoney(i.amount, ctx.tenant.baseCurrency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <>
      <PageHeader title="Approvals" subtitle="Documents waiting at an approval-matrix level assigned to your role. Rules are set under Configuration → Approval matrix." />
      <Flash searchParams={searchParams} />
      {journals > 0 && <p className="mb-4 text-sm">Also: <Link className="link" href="/app/journals?status=PENDING_APPROVAL">{journals} journal(s) awaiting maker-checker approval</Link>.</p>}
      <Card title={`Waiting for your role (${ctx.user.roleName})`} pad={false} className="mb-6"><Table rows={mine} /></Card>
      <Card title="Waiting for other roles" pad={false}><Table rows={others} /></Card>
    </>
  );
}
