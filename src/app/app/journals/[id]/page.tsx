import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { can, requireTenant } from "@/lib/context";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { isoDate } from "@/lib/services/ledger";
import { SOURCE_LABELS } from "@/lib/reference";
import { Card, Flash, PageHeader, StatusBadge, fmtDate, fmtDateTime, type SearchParams } from "@/components/ui";
import { PrintButton, SubmitButton } from "@/components/client";
import { journalWorkflowAction } from "../../actions";

export const metadata = { title: "Journal entry" };

export default async function JournalDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant();
  const tenantId = ctx.tenant.id;
  const j = await db.journalEntry.findFirst({
    where: { id, tenantId },
    include: {
      lines: { orderBy: { lineNo: "asc" }, include: { account: true, branch: true, department: true, costCentre: true } },
      period: true, reversalOf: true, reversedBy: true,
    },
  });
  if (!j) notFound();
  const userIds = [j.createdById, j.submittedById, j.approvedById, j.postedById].filter(Boolean) as string[];
  const [users, history] = await Promise.all([
    db.user.findMany({ where: { tenantId, id: { in: userIds } }, select: { id: true, name: true } }),
    db.auditLog.findMany({ where: { tenantId, entityType: "JournalEntry", entityId: id }, orderBy: { createdAt: "asc" } }),
  ]);
  const who = (uid: string | null) => users.find((u) => u.id === uid)?.name ?? "—";
  const cur = ctx.tenant.baseCurrency;
  const writable = ctx.access.level === "FULL";
  const editable = writable && j.status !== "POSTED" && can(ctx, "journal.create");
  const approvalMode = ctx.tenant.requireApproval;
  const isOwn = j.createdById === ctx.user.id || j.submittedById === ctx.user.id;
  const reversible = writable && j.status === "POSTED" && can(ctx, "journal.reverse") && !j.reversedBy && !j.reversalOfId && j.source !== "CLOSING";
  const dims = j.lines.some((l) => l.branch || l.department || l.costCentre);

  const Act = ({ intent, label, cls = "btn-secondary", confirm }: { intent: string; label: string; cls?: string; confirm?: string }) => (
    <form action={journalWorkflowAction}>
      <input type="hidden" name="id" value={j.id} />
      <SubmitButton name="intent" value={intent} className={cls} confirm={confirm}>{label}</SubmitButton>
    </form>
  );

  return (
    <>
      <PageHeader
        title={`Journal ${j.number}`}
        subtitle={<>{SOURCE_LABELS[j.source]} · {fmtDate(j.date)} · period {j.period.name} · <StatusBadge status={j.status} /></>}
        actions={
          <>
            {editable && <Link href={`/app/journals/${j.id}/edit`} className="btn-secondary">Edit</Link>}
            {editable && j.status === "DRAFT" && approvalMode && <Act intent="submit" label="Submit for approval" cls="btn-primary" />}
            {editable && j.status === "DRAFT" && !approvalMode && can(ctx, "journal.post") && <Act intent="post" label="Post to ledger" cls="btn-primary" confirm="Post this entry? Posted entries cannot be edited or deleted." />}
            {writable && j.status === "PENDING_APPROVAL" && can(ctx, "journal.approve") && !isOwn && <Act intent="approve" label="Approve & post" cls="btn-primary" confirm="Approve and post this entry to the ledger?" />}
            {editable && <Act intent="delete" label="Delete draft" cls="btn-ghost" confirm="Delete this draft? This is recorded in the audit trail." />}
            <PrintButton />
          </>
        }
      />
      <Flash searchParams={searchParams} />

      {j.reversalOf && <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-2 text-sm">This entry reverses <Link className="link" href={`/app/journals/${j.reversalOf.id}`}>{j.reversalOf.number}</Link>.</div>}
      {j.reversedBy && <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm">This entry was reversed by <Link className="link" href={`/app/journals/${j.reversedBy.id}`}>{j.reversedBy.number}</Link>.</div>}

      <Card className="mb-6">
        <dl className="grid gap-4 text-sm sm:grid-cols-4">
          <div><dt className="label">Narration</dt><dd>{j.description}</dd></div>
          <div><dt className="label">Reference</dt><dd>{j.reference || "—"}</dd></div>
          <div><dt className="label">Prepared by</dt><dd>{who(j.createdById)} · {fmtDateTime(j.createdAt)}</dd></div>
          <div><dt className="label">{j.approvedById ? "Approved & posted by" : "Posted by"}</dt><dd>{j.postedById ? `${who(j.postedById)} · ${fmtDateTime(j.postedAt)}` : "Not posted"}</dd></div>
        </dl>
      </Card>

      <Card pad={false} className="mb-6">
        <table className="table">
          <thead><tr><th>#</th><th>Account</th><th>Description</th>{dims && <th>Analysis</th>}<th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead>
          <tbody>
            {j.lines.map((l) => (
              <tr key={l.id}>
                <td className="text-slate-400">{l.lineNo}</td>
                <td><Link className="link" href={`/app/ledger?account=${l.accountId}&from=${isoDate(j.period.startDate)}`}>{l.account.code}</Link> {l.account.name}</td>
                <td className="text-slate-600">{l.description}</td>
                {dims && <td className="text-xs text-slate-500">{[l.branch?.name, l.department?.name, l.costCentre?.name].filter(Boolean).join(" · ")}</td>}
                <td className="num">{formatMoney(toMinor(l.debit), undefined, { blankZero: true })}</td>
                <td className="num">{formatMoney(toMinor(l.credit), undefined, { blankZero: true })}</td>
              </tr>
            ))}
            <tr className="bg-slate-50 font-semibold">
              <td colSpan={dims ? 4 : 3} className="text-right">Totals ({cur})</td>
              <td className="num">{formatMoney(toMinor(j.totalDebit))}</td>
              <td className="num">{formatMoney(toMinor(j.totalCredit))}</td>
            </tr>
          </tbody>
        </table>
      </Card>

      <div className="no-print grid gap-6 lg:grid-cols-2">
        {writable && j.status === "PENDING_APPROVAL" && can(ctx, "journal.approve") && !isOwn && (
          <Card title="Reject and return to preparer">
            <form action={journalWorkflowAction} className="flex gap-2">
              <input type="hidden" name="id" value={j.id} />
              <input name="reason" required placeholder="Reason" className="input" />
              <SubmitButton name="intent" value="reject" className="btn-secondary">Reject</SubmitButton>
            </form>
          </Card>
        )}
        {reversible && (
          <Card title="Reverse this entry">
            <p className="mb-3 text-sm text-slate-600">Posts an equal and opposite entry. Use this to correct mistakes, then record the correct entry.</p>
            <form action={journalWorkflowAction} className="grid gap-2 sm:grid-cols-3">
              <input type="hidden" name="id" value={j.id} />
              <input type="date" name="date" required defaultValue={isoDate(new Date())} className="input" aria-label="Reversal date" />
              <input name="reason" required placeholder="Reason for reversal" className="input sm:col-span-2" />
              <div className="sm:col-span-3"><SubmitButton name="intent" value="reverse" className="btn-danger" confirm="Post a reversing entry?">Post reversal</SubmitButton></div>
            </form>
          </Card>
        )}
        <Card title="History">
          <ol className="space-y-1 text-sm">
            {history.map((h) => (
              <li key={h.id}><span className="text-slate-500">{fmtDateTime(h.createdAt)}</span> · {h.userName} · {h.action.replace(/^journal\./, "").replace(/[._]/g, " ")}</li>
            ))}
          </ol>
        </Card>
      </div>
    </>
  );
}
