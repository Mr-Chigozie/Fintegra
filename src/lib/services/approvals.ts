/**
 * Approval matrix engine, shared by every document type. Rules (Configuration
 * → Approval matrix) say which role approves at which level from which amount.
 * A document with no applicable rule needs no matrix approval.
 */
import { db, type Tx } from "../db";
import { toMinor, type Minor } from "../accounting/money";
import { approvalBlocker, nextApprovalLevel, requiredLevels, type ApprovalRuleLite } from "../finance/calc";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import type { Actor } from "./ledger";
import { notifyApprovalNeeded, notifyDecision, resolveRequests } from "./notifications";

export const DOC_TYPES = {
  INVOICE: "Customer invoice",
  BILL: "Supplier bill",
  RECEIPT: "Customer receipt",
  PAYMENT: "Supplier payment",
  BUDGET: "Budget",
  PAYROLL: "Pay run",
  TAX: "Tax remittance",
} as const;
export type DocType = keyof typeof DOC_TYPES;

export interface Approver extends Actor { roleId: string }

async function rulesFor(tx: Tx | typeof db, tenantId: string, docType: DocType): Promise<ApprovalRuleLite[]> {
  const rules = await tx.approvalRule.findMany({ where: { tenantId, docType, active: true } });
  return rules.map((r) => ({ id: r.id, level: r.level, minAmount: toMinor(r.minAmount), roleId: r.roleId }));
}

async function currentRound(tx: Tx | typeof db, tenantId: string, docType: DocType, docId: string) {
  const last = await tx.approvalAction.findFirst({ where: { tenantId, docType, docId }, orderBy: { round: "desc" } });
  return last?.round ?? 0;
}

/** Does this amount need matrix approval? Starts a new approval round if so. */
export async function startApproval(tx: Tx, tenantId: string, docType: DocType, docId: string, amount: Minor): Promise<boolean> {
  const required = requiredLevels(await rulesFor(tx, tenantId, docType), amount);
  if (required.length === 0) return false;
  // A marker row opens the round so earlier approvals do not carry over
  const round = (await currentRound(tx, tenantId, docType, docId)) + 1;
  await tx.approvalAction.create({ data: { tenantId, docType, docId, level: 0, userId: "", userName: "", decision: "SUBMITTED", round } });
  const first = nextApprovalLevel(required, []);
  if (first) await notifyApprovalNeeded(tx, tenantId, docType, docId, first.roleId, first.level);
  return true;
}

export interface ApprovalState { required: ApprovalRuleLite[]; next: ApprovalRuleLite | null; actions: { level: number; userId: string; userName: string; decision: string; comment: string | null; createdAt: Date }[] }

export async function approvalState(tx: Tx | typeof db, tenantId: string, docType: DocType, docId: string, amount: Minor): Promise<ApprovalState> {
  const required = requiredLevels(await rulesFor(tx, tenantId, docType), amount);
  const round = await currentRound(tx, tenantId, docType, docId);
  const actions = await tx.approvalAction.findMany({ where: { tenantId, docType, docId, round, level: { gt: 0 } }, orderBy: { createdAt: "asc" } });
  return { required, next: nextApprovalLevel(required, actions), actions };
}

/** Record an approval at the current level. Returns true when every level has approved. */
export async function recordApproval(tx: Tx, user: Approver, docType: DocType, docId: string, amount: Minor, preparers: (string | null | undefined)[], comment?: string): Promise<boolean> {
  const state = await approvalState(tx, user.tenantId, docType, docId, amount);
  if (!state.next) throw new UserError("This document has no approval outstanding.");
  const block = approvalBlocker(state.next, { id: user.userId, roleId: user.roleId }, preparers, state.actions);
  if (block) throw new UserError(block);
  const round = await currentRound(tx, user.tenantId, docType, docId);
  await tx.approvalAction.create({
    data: { tenantId: user.tenantId, docType, docId, level: state.next.level, userId: user.userId, userName: user.userName, decision: "APPROVED", comment: comment || null, round },
  });
  await auditTenant({ ...user, action: `approval.${docType.toLowerCase()}.approve`, entityType: docType, entityId: docId, details: { level: state.next.level } }, tx);
  const after = nextApprovalLevel(state.required, [...state.actions, { level: state.next.level, userId: user.userId, decision: "APPROVED" }]);
  await resolveRequests(tx, user.tenantId, docType, docId);
  const prep = preparers.filter((p): p is string => !!p);
  if (after) await notifyApprovalNeeded(tx, user.tenantId, docType, docId, after.roleId, after.level, [user.userId, ...state.actions.map((a) => a.userId)]);
  else await notifyDecision(tx, user.tenantId, docType, docId, "APPROVED", user, undefined, prep);
  return after === null;
}

export async function recordRejection(tx: Tx, user: Approver, docType: DocType, docId: string, amount: Minor, reason: string) {
  if (!reason.trim()) throw new UserError("Give a reason for returning the document.");
  const state = await approvalState(tx, user.tenantId, docType, docId, amount);
  if (!state.next) throw new UserError("This document has no approval outstanding.");
  if (state.next.roleId !== user.roleId) throw new UserError("This approval level belongs to a different role.");
  const round = await currentRound(tx, user.tenantId, docType, docId);
  await tx.approvalAction.create({
    data: { tenantId: user.tenantId, docType, docId, level: state.next.level, userId: user.userId, userName: user.userName, decision: "REJECTED", comment: reason.trim(), round },
  });
  await auditTenant({ ...user, action: `approval.${docType.toLowerCase()}.reject`, entityType: docType, entityId: docId, details: { level: state.next.level, reason } }, tx);
  await resolveRequests(tx, user.tenantId, docType, docId);
  await notifyDecision(tx, user.tenantId, docType, docId, "REJECTED", user, reason.trim());
}

/** Documents of every type whose next approval step belongs to this role. */
export async function approvalInbox(tenantId: string, roleId: string) {
  const [docs, settlements, budgets, payRuns, remittances] = await Promise.all([
    db.partyDocument.findMany({ where: { tenantId, status: "PENDING_APPROVAL" }, include: { party: true } }),
    db.settlement.findMany({ where: { tenantId, status: "PENDING_APPROVAL" }, include: { party: true } }),
    db.budget.findMany({ where: { tenantId, status: "PENDING_APPROVAL" }, include: { lines: true } }),
    db.payRun.findMany({ where: { tenantId, status: "PENDING_APPROVAL" } }),
    db.taxRemittance.findMany({ where: { tenantId, status: "PENDING_APPROVAL" } }),
  ]);
  const items: { docType: DocType; id: string; label: string; party?: string; amount: Minor; date: Date; href: string; level: number; mine: boolean }[] = [];
  const push = async (docType: DocType, id: string, label: string, amount: Minor, date: Date, href: string, party?: string) => {
    const st = await approvalState(db, tenantId, docType, id, amount);
    if (!st.next) return;
    items.push({ docType, id, label, party, amount, date, href, level: st.next.level, mine: st.next.roleId === roleId });
  };
  for (const d of docs) await push(d.kind, d.id, d.number, toMinor(d.total), d.date, `/app/${d.kind === "INVOICE" ? "revenue" : "expenditure"}/documents/${d.id}`, d.party.name);
  for (const s of settlements) await push(s.kind, s.id, s.number, toMinor(s.amount), s.date, `/app/${s.kind === "RECEIPT" ? "revenue" : "expenditure"}/settlements/${s.id}`, s.party.name);
  for (const b of budgets) await push("BUDGET", b.id, b.name, b.lines.reduce((t, l) => t + toMinor(l.amount), 0n), b.createdAt, `/app/budgets/${b.id}`);
  for (const p of payRuns) await push("PAYROLL", p.id, `Pay run ${p.period}`, toMinor(p.gross), p.payDate, `/app/payroll/runs/${p.id}`);
  for (const r of remittances) await push("TAX", r.id, `${r.kind} remittance`, toMinor(r.amount), r.date, `/app/tax/remittances/${r.id}`);
  return items.sort((a, b) => a.date.getTime() - b.date.getTime());
}
