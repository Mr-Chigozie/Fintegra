/**
 * Budget preparation and approval. An approved budget (status POSTED) is the
 * one budget control uses for its fiscal year; approving a revision
 * supersedes the earlier approved version.
 */
import type { BudgetControl } from "@prisma/client";
import { db, type Tx } from "../db";
import { toDecimalString, toMinor } from "../accounting/money";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { emitEvent } from "./webhooks";
import type { Actor } from "./ledger";
import { recordApproval, recordRejection, startApproval, type Approver } from "./approvals";

const TX = { timeout: 20_000 };

export async function createBudget(actor: Actor, input: { fiscalYearId: string; name: string; control: BudgetControl; copyFromId?: string }) {
  if (!input.name.trim()) throw new UserError("Enter a budget name.");
  const fy = await db.fiscalYear.findFirst({ where: { id: input.fiscalYearId, tenantId: actor.tenantId } });
  if (!fy) throw new UserError("Select a financial year.");
  return db.$transaction(async (tx) => {
    const b = await tx.budget.create({ data: { tenantId: actor.tenantId, fiscalYearId: fy.id, name: input.name.trim(), control: input.control, createdById: actor.userId } });
    if (input.copyFromId) {
      const src = await tx.budgetLine.findMany({ where: { budgetId: input.copyFromId, tenantId: actor.tenantId } });
      await tx.budgetLine.createMany({ data: src.map((l) => ({ tenantId: actor.tenantId, budgetId: b.id, accountId: l.accountId, departmentId: l.departmentId, amount: l.amount })) });
    }
    await auditTenant({ ...actor, action: "budget.create", entityType: "Budget", entityId: b.id, details: { name: b.name, fy: fy.name } }, tx);
    return b.id;
  }, TX);
}

/** Replace a draft budget's lines. Rows with a zero amount are dropped. */
export async function saveBudgetLines(actor: Actor, budgetId: string, rows: { accountId: string; departmentId?: string; amount: string }[], control?: BudgetControl) {
  await db.$transaction(async (tx) => {
    const b = await tx.budget.findFirst({ where: { id: budgetId, tenantId: actor.tenantId } });
    if (!b) throw new UserError("Budget not found.");
    if (b.status !== "DRAFT") throw new UserError("Only a draft budget can be changed. Create a revision instead.");
    const clean = rows.filter((r) => r.accountId && r.amount.trim() !== "").map((r, i) => {
      let amt;
      try { amt = toMinor(r.amount); } catch { throw new UserError(`Row ${i + 1}: invalid amount.`); }
      if (amt < 0n) throw new UserError(`Row ${i + 1}: amounts cannot be negative.`);
      return { accountId: r.accountId, departmentId: r.departmentId || null, amount: amt };
    }).filter((r) => r.amount > 0n);
    const seen = new Set<string>();
    for (const r of clean) {
      const k = `${r.accountId}|${r.departmentId ?? ""}`;
      if (seen.has(k)) throw new UserError("Each account and department combination can appear only once.");
      seen.add(k);
    }
    const accts = await tx.account.findMany({ where: { tenantId: actor.tenantId, id: { in: clean.map((r) => r.accountId) }, type: { in: ["INCOME", "EXPENSE", "ASSET"] } } });
    if (accts.length !== new Set(clean.map((r) => r.accountId)).size) throw new UserError("Budget lines must use income, expense or asset (capital) accounts.");
    await tx.budgetLine.deleteMany({ where: { budgetId, tenantId: actor.tenantId } });
    await tx.budgetLine.createMany({ data: clean.map((r) => ({ tenantId: actor.tenantId, budgetId, accountId: r.accountId, departmentId: r.departmentId, amount: toDecimalString(r.amount) })) });
    if (control) await tx.budget.update({ where: { id: budgetId }, data: { control } });
    await auditTenant({ ...actor, action: "budget.lines.save", entityType: "Budget", entityId: budgetId, details: { lines: clean.length } }, tx);
  }, TX);
}

async function approveFinal(tx: Tx, actor: Actor, budgetId: string) {
  const b = await tx.budget.findFirstOrThrow({ where: { id: budgetId, tenantId: actor.tenantId } });
  const prior = await tx.budget.findMany({ where: { tenantId: actor.tenantId, fiscalYearId: b.fiscalYearId, status: "POSTED", id: { not: b.id } } });
  for (const p of prior) await tx.budget.update({ where: { id: p.id }, data: { status: "VOID" } });
  await tx.budget.update({ where: { id: budgetId }, data: { status: "POSTED", approvedAt: new Date() } });
  await auditTenant({ ...actor, action: "budget.approve", entityType: "Budget", entityId: budgetId, details: { superseded: prior.map((p) => p.name) } }, tx);
  await emitEvent(tx, actor.tenantId, "budget.approved", { budgetId, name: b.name, fiscalYearId: b.fiscalYearId, total: toDecimalString(await totalOf(tx, actor.tenantId, budgetId)) });
}

const totalOf = async (tx: Tx, tenantId: string, budgetId: string) =>
  (await tx.budgetLine.findMany({ where: { budgetId, tenantId } })).reduce((t, l) => t + toMinor(l.amount), 0n);

export async function submitBudget(actor: Actor, budgetId: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const b = await tx.budget.findFirst({ where: { id: budgetId, tenantId: actor.tenantId } });
    if (!b || b.status !== "DRAFT") throw new UserError("Only a draft budget can be submitted.");
    const total = await totalOf(tx, actor.tenantId, budgetId);
    if (total <= 0n) throw new UserError("Add budget lines before submitting.");
    if (await startApproval(tx, actor.tenantId, "BUDGET", budgetId, total)) {
      await tx.budget.update({ where: { id: budgetId }, data: { status: "PENDING_APPROVAL", submittedById: actor.userId } });
      return "Budget submitted for approval.";
    }
    await approveFinal(tx, actor, budgetId);
    return "Budget approved. It now controls expenditure for its financial year.";
  }, TX);
}

export async function approveBudget(user: Approver, budgetId: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const b = await tx.budget.findFirst({ where: { id: budgetId, tenantId: user.tenantId } });
    if (!b || b.status !== "PENDING_APPROVAL") throw new UserError("This budget is not awaiting approval.");
    const done = await recordApproval(tx, user, "BUDGET", budgetId, await totalOf(tx, user.tenantId, budgetId), [b.createdById, b.submittedById]);
    if (!done) return "Approved. Waiting for the next approval level.";
    await approveFinal(tx, user, budgetId);
    return "Budget fully approved and now in force.";
  }, TX);
}

export async function rejectBudget(user: Approver, budgetId: string, reason: string) {
  await db.$transaction(async (tx) => {
    const b = await tx.budget.findFirst({ where: { id: budgetId, tenantId: user.tenantId } });
    if (!b || b.status !== "PENDING_APPROVAL") throw new UserError("This budget is not awaiting approval.");
    await recordRejection(tx, user, "BUDGET", budgetId, await totalOf(tx, user.tenantId, budgetId), reason);
    await tx.budget.update({ where: { id: budgetId }, data: { status: "DRAFT", submittedById: null } });
  }, TX);
}
