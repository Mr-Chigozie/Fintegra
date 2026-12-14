/**
 * Approval alerts. Written in the same transaction as the approval step, so an
 * alert exists exactly when the step committed; shown in-app at once and
 * emailed afterwards by deliverNotifications() (after the response, and by the
 * scheduled /api/cron/outbox job as a retry).
 *
 *   submitted / next level due  → every active user holding the approving role
 *   approved (final) / returned → the preparer and submitter
 * Open "approval needed" alerts are marked read when someone acts on the item.
 */
import { db, type Tx } from "../db";
import { formatMoney, toMinor, type Minor } from "../accounting/money";
import { effectivePermissions } from "../permissions";

type Client = Tx | typeof db;
export type AlertDocType = "INVOICE" | "BILL" | "RECEIPT" | "PAYMENT" | "BUDGET" | "PAYROLL" | "TAX" | "JOURNAL";

const DOC_LABEL: Record<AlertDocType, string> = {
  INVOICE: "Customer invoice", BILL: "Supplier bill", RECEIPT: "Customer receipt", PAYMENT: "Supplier payment",
  BUDGET: "Budget", PAYROLL: "Pay run", TAX: "Tax remittance", JOURNAL: "Journal",
};

export interface DocRef { label: string; href: string; amount: Minor; currency: string; preparers: string[] }

/** What an approval item is called, where it lives and who prepared it. */
export async function docRef(tx: Client, tenantId: string, docType: AlertDocType, docId: string): Promise<DocRef | null> {
  const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrency: true } });
  const currency = t?.baseCurrency ?? "NGN";
  const ids = (...x: (string | null | undefined)[]) => [...new Set(x.filter((v): v is string => !!v))];
  switch (docType) {
    case "INVOICE": case "BILL": {
      const d = await tx.partyDocument.findFirst({ where: { id: docId, tenantId }, include: { party: true } });
      if (!d) return null;
      return { label: `${DOC_LABEL[docType]} ${d.number} · ${d.party.name}`, href: `/app/${d.kind === "INVOICE" ? "revenue" : "expenditure"}/documents/${d.id}`, amount: toMinor(d.total), currency, preparers: ids(d.createdById, d.submittedById) };
    }
    case "RECEIPT": case "PAYMENT": {
      const s = await tx.settlement.findFirst({ where: { id: docId, tenantId }, include: { party: true } });
      if (!s) return null;
      return { label: `${DOC_LABEL[docType]} ${s.number} · ${s.party.name}`, href: `/app/${s.kind === "RECEIPT" ? "revenue" : "expenditure"}/settlements/${s.id}`, amount: toMinor(s.amount), currency, preparers: ids(s.createdById, s.submittedById) };
    }
    case "BUDGET": {
      const b = await tx.budget.findFirst({ where: { id: docId, tenantId }, include: { lines: { select: { amount: true } } } });
      if (!b) return null;
      return { label: `Budget ${b.name}`, href: `/app/budgets/${b.id}`, amount: b.lines.reduce((s, l) => s + toMinor(l.amount), 0n), currency, preparers: ids(b.createdById, b.submittedById) };
    }
    case "PAYROLL": {
      const r = await tx.payRun.findFirst({ where: { id: docId, tenantId } });
      if (!r) return null;
      return { label: `Pay run ${r.period}`, href: `/app/payroll/runs/${r.id}`, amount: toMinor(r.gross), currency, preparers: ids(r.createdById, r.submittedById) };
    }
    case "TAX": {
      const r = await tx.taxRemittance.findFirst({ where: { id: docId, tenantId } });
      if (!r) return null;
      return { label: `${r.kind} remittance ${r.reference ?? ""}`.trim(), href: `/app/tax/remittances/${r.id}`, amount: toMinor(r.amount), currency, preparers: ids(r.createdById, r.submittedById) };
    }
    case "JOURNAL": {
      const j = await tx.journalEntry.findFirst({ where: { id: docId, tenantId } });
      if (!j) return null;
      return { label: `Journal ${j.number} · ${j.description}`.slice(0, 160), href: `/app/journals/${j.id}`, amount: toMinor(j.totalDebit), currency, preparers: ids(j.createdById, j.submittedById) };
    }
  }
}

async function create(tx: Client, tenantId: string, userIds: string[], n: { kind: string; title: string; body: string; href: string; entityType: string; entityId: string }) {
  const users = await tx.user.findMany({ where: { tenantId, id: { in: userIds }, active: true }, select: { id: true } });
  if (!users.length) return 0;
  await tx.notification.createMany({ data: users.map((u) => ({ tenantId, userId: u.id, ...n })) });
  return users.length;
}

/** Mark open "approval needed" alerts for an item as read (someone acted on it). */
export async function resolveRequests(tx: Client, tenantId: string, entityType: string, entityId: string) {
  await tx.notification.updateMany({ where: { tenantId, entityType, entityId, kind: "APPROVAL_REQUEST", readAt: null }, data: { readAt: new Date() } });
}

/** Tell every user holding `roleId` that an item waits for them at `level`. */
export async function notifyApprovalNeeded(tx: Client, tenantId: string, docType: AlertDocType, docId: string, roleId: string, level: number, exclude: string[] = [], approverUserId?: string | null) {
  const ref = await docRef(tx, tenantId, docType, docId);
  if (!ref) return 0;
  // A named approver gets the alert alone; otherwise everyone holding the role.
  const users = await tx.user.findMany({ where: { tenantId, roleId, active: true, ...(approverUserId ? { id: approverUserId } : {}), NOT: { id: { in: [...exclude, ...ref.preparers] } } }, select: { id: true } });
  return create(tx, tenantId, users.map((u) => u.id), {
    kind: "APPROVAL_REQUEST", title: `Approval needed: ${ref.label}`,
    body: `${ref.label} for ${formatMoney(ref.amount, ref.currency)} is waiting for your approval (level ${level}).`,
    href: ref.href, entityType: docType, entityId: docId,
  });
}

/** Journals (maker-checker): every active user whose role may approve journals. */
export async function notifyJournalApprovers(tx: Client, tenantId: string, journalId: string) {
  const ref = await docRef(tx, tenantId, "JOURNAL", journalId);
  if (!ref) return 0;
  const users = await tx.user.findMany({ where: { tenantId, active: true, id: { notIn: ref.preparers } }, include: { role: true } });
  const approvers = users.filter((u) => effectivePermissions(u.role).includes("journal.approve")).map((u) => u.id);
  return create(tx, tenantId, approvers, {
    kind: "APPROVAL_REQUEST", title: `Approval needed: ${ref.label}`,
    body: `${ref.label} for ${formatMoney(ref.amount, ref.currency)} is waiting for approval.`,
    href: ref.href, entityType: "JOURNAL", entityId: journalId,
  });
}

/** Tell the preparer and submitter the outcome. */
export async function notifyDecision(tx: Client, tenantId: string, docType: AlertDocType, docId: string, decision: "APPROVED" | "REJECTED", by: { userId: string; userName: string }, reason?: string, preparers?: string[]) {
  const ref = await docRef(tx, tenantId, docType, docId);
  if (!ref) return 0;
  const to = (preparers ?? ref.preparers).filter((id) => id !== by.userId);
  return create(tx, tenantId, to, decision === "APPROVED"
    ? { kind: "APPROVED", title: `Approved: ${ref.label}`, body: `${by.userName} gave the final approval for ${ref.label} (${formatMoney(ref.amount, ref.currency)}). It has been posted.`, href: ref.href, entityType: docType, entityId: docId }
    : { kind: "REJECTED", title: `Returned: ${ref.label}`, body: `${by.userName} returned ${ref.label} (${formatMoney(ref.amount, ref.currency)}).${reason ? ` Reason: ${reason}` : ""}`, href: ref.href, entityType: docType, entityId: docId });
}

export const unreadCount = (userId: string) => db.notification.count({ where: { userId, readAt: null } });

const baseUrl = () => (process.env.APP_URL || process.env.URL || "").replace(/\/$/, "");

/** Email pending alerts. Safe to run concurrently: each row is claimed before sending. */
export async function deliverNotifications(opts: { limit?: number } = {}): Promise<{ sent: number; skipped: number; failed: number }> {
  const { mailConfigured, sendMail } = await import("../mail");
  const res = { sent: 0, skipped: 0, failed: 0 };
  const due = await db.notification.findMany({
    where: { emailStatus: "PENDING" }, include: { user: { select: { email: true, emailAlerts: true, active: true } }, tenant: { select: { name: true } } },
    orderBy: { createdAt: "asc" }, take: opts.limit ?? 50,
  });
  for (const n of due) {
    const skip = !mailConfigured() || !n.user.emailAlerts || !n.user.active || Date.now() - n.createdAt.getTime() > 2 * 86_400_000;
    const claimed = await db.notification.updateMany({ where: { id: n.id, emailStatus: "PENDING" }, data: { emailStatus: skip ? "SKIPPED" : "SENDING" } });
    if (!claimed.count) continue;
    if (skip) { res.skipped++; continue; }
    const link = n.href ? `${baseUrl()}${n.href}` : "";
    try {
      await sendMail({
        tenantId: n.tenantId, userId: n.userId, to: n.user.email, subject: `[${n.tenant.name}] ${n.title}`,
        text: `${n.body ?? n.title}\n\n${link ? `Open it: ${link}\n\n` : ""}You receive this because of your role in ${n.tenant.name}. You can turn off email alerts under Notifications.`,
        entityType: "Notification", entityId: n.id,
      });
      await db.notification.update({ where: { id: n.id }, data: { emailStatus: "SENT", emailedAt: new Date() } });
      res.sent++;
    } catch {
      await db.notification.update({ where: { id: n.id }, data: { emailStatus: "FAILED" } });
      res.failed++;
    }
  }
  return res;
}
