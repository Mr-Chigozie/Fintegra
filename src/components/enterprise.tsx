import Link from "next/link";
import { db } from "@/lib/db";
import type { TenantContext } from "@/lib/context";
import { MODULES, type ModuleKey } from "@/lib/modules";
import { formatMoney, type Minor } from "@/lib/accounting/money";
import { approvalState, type DocType } from "@/lib/services/approvals";
import { Badge, Card, fmtDateTime } from "./ui";
import { SubmitButton } from "./client";

/** Shown instead of a module page when the company's plan does not include it. */
export function ModuleOff({ module }: { module: ModuleKey }) {
  const m = MODULES.find((x) => x.key === module);
  return (
    <Card>
      <p className="text-sm text-slate-600"><b>{m?.name}</b> is not included in your subscription. {m?.description}.</p>
      <p className="mt-2 text-sm text-slate-500">Ask your platform administrator to enable it for your company.</p>
    </Card>
  );
}

export function Tabs({ tabs, current }: { tabs: [string, string][]; current: string }) {
  return (
    <div className="no-print mb-5 flex flex-wrap gap-1 border-b border-slate-200">
      {tabs.map(([href, label]) => (
        <Link key={href} href={href} className={`-mb-px border-b-2 px-3 py-2 text-sm ${current === href ? "border-brand-600 font-medium text-brand-700" : "border-transparent text-slate-600 hover:text-slate-900"}`}>{label}</Link>
      ))}
    </div>
  );
}

/** Budgets reuse DocumentStatus: POSTED means approved and in force, VOID means superseded. */
export const TREASURY_TABS: [string, string][] = [["/app/treasury", "Banks and cash"], ["/app/treasury/registers", "Investments and borrowings"], ["/app/treasury/fx", "Foreign exchange"]];

export const BUDGET_STATUS: Record<string, string> = { DRAFT: "DRAFT", PENDING_APPROVAL: "PENDING_APPROVAL", POSTED: "APPROVED", VOID: "SUPERSEDED" };

export const DOC_STATUS_LABEL: Record<string, string> = { DRAFT: "Draft", PENDING_APPROVAL: "Awaiting approval", POSTED: "Posted", PAID: "Paid", VOID: "Void" };

/**
 * Approval matrix panel: the levels that apply, who has acted, and approve /
 * return buttons when the next level belongs to the viewer's role.
 */
export async function ApprovalPanel({ ctx, docType, docId, amount, status, action, hidden }: {
  ctx: TenantContext; docType: DocType; docId: string; amount: Minor; status: string;
  action: (f: FormData) => Promise<void>; hidden: Record<string, string>;
}) {
  const [st, roles, users] = await Promise.all([
    approvalState(db, ctx.tenant.id, docType, docId, amount),
    db.role.findMany({ where: { tenantId: ctx.tenant.id } }),
    db.user.findMany({ where: { tenantId: ctx.tenant.id }, select: { id: true, name: true } }),
  ]);
  if (!st.required.length && !st.actions.length) return null;
  const roleName = new Map(roles.map((r) => [r.id, r.name]));
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const dept = st.required.find((r) => r.departmentId)?.departmentId;
  const deptRow = dept ? await db.department.findUnique({ where: { id: dept }, select: { code: true, name: true } }) : null;
  const who = (r: { roleId: string; approverUserId?: string | null }) => r.approverUserId ? `${userName.get(r.approverUserId) ?? "Named approver"} (${roleName.get(r.roleId) ?? "role"})` : roleName.get(r.roleId) ?? "Unknown role";
  const canAct = status === "PENDING_APPROVAL" && st.next && st.next.roleId === ctx.user.roleId && (!st.next.approverUserId || st.next.approverUserId === ctx.user.id) && ctx.permissions.has("documents.approve") && ctx.access.level === "FULL";
  const approvedLevels = new Set(st.actions.filter((a) => a.decision === "APPROVED").map((a) => a.level));
  const Hidden = () => <>{Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}</>;
  return (
    <Card title="Approval matrix">
      <p className="mb-2 text-xs text-slate-500">{deptRow ? `Chain for ${deptRow.code} ${deptRow.name}` : "Company-wide chain"}</p>
      <ol className="space-y-2 text-sm">
        {st.required.map((r) => (
          <li key={r.level} className="flex items-center justify-between gap-2">
            <span>Level {r.level}: <b>{who(r)}</b> <span className="text-xs text-slate-500">(from {formatMoney(r.minAmount, ctx.tenant.baseCurrency)})</span></span>
            {approvedLevels.has(r.level) ? <Badge color="green">approved</Badge> : status === "PENDING_APPROVAL" && st.next?.level === r.level ? <Badge color="amber">waiting</Badge> : <Badge>pending</Badge>}
          </li>
        ))}
      </ol>
      {st.actions.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-xs text-slate-600">
          {st.actions.map((a, i) => <li key={i}>{fmtDateTime(a.createdAt)} · L{a.level} {a.decision.toLowerCase()} by {a.userName}{a.comment ? `: ${a.comment}` : ""}</li>)}
        </ul>
      )}
      {canAct && (
        <div className="mt-4 space-y-3 border-t border-slate-200 pt-3">
          <form action={action} className="flex gap-2">
            <Hidden /><input type="hidden" name="intent" value="approve" />
            <input name="comment" placeholder="Comment (optional)" className="input" />
            <SubmitButton>Approve</SubmitButton>
          </form>
          <form action={action} className="flex gap-2">
            <Hidden /><input type="hidden" name="intent" value="reject" />
            <input name="reason" placeholder="Reason for returning" required className="input" />
            <SubmitButton className="btn-secondary">Return</SubmitButton>
          </form>
        </div>
      )}
      {status === "PENDING_APPROVAL" && !canAct && st.next && (
        <p className="mt-3 text-xs text-slate-500">Waiting for {who(st.next)}.</p>
      )}
    </Card>
  );
}

/** Cancel a posted document by reversing its ledger entry (needs journal.reverse). */
export function CancelPosted({ ctx, action, hidden, what }: { ctx: TenantContext; action: (f: FormData) => Promise<void>; hidden: Record<string, string>; what: string }) {
  if (!ctx.permissions.has("journal.reverse") || ctx.access.level !== "FULL") return null;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <Card title={`Cancel ${what}`}>
      <form action={action} className="space-y-2">
        {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="intent" value="cancel" />
        <input type="date" name="date" defaultValue={today} required className="input" />
        <input name="reason" placeholder="Reason" required className="input" />
        <SubmitButton className="btn-danger" confirm={`Cancel this ${what}? Its ledger entry will be reversed.`}>Cancel and reverse</SubmitButton>
      </form>
      <p className="mt-2 text-xs text-slate-500">The original entry stays in the ledger; an equal and opposite reversal is posted.</p>
    </Card>
  );
}
