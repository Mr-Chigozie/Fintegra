import "server-only";
import type { BillingCycle, PaymentMethod } from "@prisma/client";
import { db, type Tx } from "../db";
import { UserError } from "../errors";
import { auditPlatform, auditTenant } from "../audit";
import { toDecimalString, toMinor } from "../accounting/money";
import { addCycle, priceForCycle } from "../subscription";
import { getPlatformSettings } from "../settings";

const CYCLE_LABEL: Record<BillingCycle, string> = { MONTHLY: "Monthly", QUARTERLY: "Quarterly", ANNUAL: "Annual" };

async function nextInvoiceNumber(tx: Tx, invoicePrefix: string) {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('sub_invoice_seq') AS n`;
  return `${invoicePrefix}-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(5, "0")}`;
}

/**
 * Issue a renewal (or plan-change) invoice. The service period starts when the
 * current paid period ends, or today if the subscription is in trial/expired.
 */
export async function issueInvoice(opts: {
  tenantId: string; planId?: string; billingCycle?: BillingCycle;
  by: { kind: "platform"; id: string } | { kind: "tenant"; id: string; name: string };
}) {
  const sub = await db.subscription.findUnique({ where: { tenantId: opts.tenantId }, include: { plan: true } });
  if (!sub) throw new UserError("Company has no subscription.");
  const open = await db.subscriptionInvoice.findFirst({ where: { tenantId: opts.tenantId, status: "ISSUED" } });
  if (open) throw new UserError(`Invoice ${open.number} is still outstanding. Pay or void it first.`);

  const plan = opts.planId ? await db.plan.findFirst({ where: { id: opts.planId, isActive: true } }) : sub.plan;
  if (!plan) throw new UserError("Plan not found.");
  if (plan.isCustom && opts.by.kind === "tenant") throw new UserError("Contact us to subscribe to this plan.");
  const cycle = opts.billingCycle ?? sub.billingCycle;
  const changing = plan.id !== sub.planId || cycle !== sub.billingCycle;

  // Contracted price is kept on renewals; plan changes use the plan's list price
  const base = toMinor(changing ? (priceForCycle(plan, cycle) as { toString(): string }) : sub.price);
  const discount = changing ? 0n : toMinor(sub.discountPct);
  const amount = base - (base * discount) / 10000n;

  const now = new Date();
  const start = sub.status === "ACTIVE" && sub.currentPeriodEnd > now && !changing ? sub.currentPeriodEnd : now;
  const end = addCycle(start, cycle);

  const { invoicePrefix } = await getPlatformSettings();
  const inv = await db.$transaction(async (tx) =>
    tx.subscriptionInvoice.create({
      data: {
        number: await nextInvoiceNumber(tx, invoicePrefix), tenantId: opts.tenantId, subscriptionId: sub.id,
        description: `${plan.name} plan — ${CYCLE_LABEL[cycle]} subscription`,
        planId: plan.id, billingCycle: cycle,
        amount: toDecimalString(amount), currency: plan.currency,
        periodStart: start, periodEnd: end, dueDate: new Date(Math.max(now.getTime(), start.getTime())),
      },
    }),
  );
  if (opts.by.kind === "platform") {
    await auditPlatform({ actorId: opts.by.id, action: "invoice.issue", targetType: "Tenant", targetId: opts.tenantId, details: { number: inv.number, amount: inv.amount.toString() } });
  } else {
    await auditTenant({ tenantId: opts.tenantId, userId: opts.by.id, userName: opts.by.name, action: "billing.invoice.request", entityType: "SubscriptionInvoice", entityId: inv.id, details: { number: inv.number } });
  }
  return inv;
}

/** Customer submits proof of payment (bank transfer reference) for verification. */
export async function submitPayment(tenantId: string, user: { id: string; name: string }, invoiceId: string, method: PaymentMethod, reference: string, note?: string) {
  const inv = await db.subscriptionInvoice.findFirst({ where: { id: invoiceId, tenantId } });
  if (!inv) throw new UserError("Invoice not found.");
  if (inv.status !== "ISSUED") throw new UserError("This invoice is not awaiting payment.");
  if (!reference.trim()) throw new UserError("Enter the payment reference.");
  const pending = await db.subscriptionPayment.findFirst({ where: { invoiceId, status: "PENDING" } });
  if (pending) throw new UserError("A payment for this invoice is already awaiting verification.");
  await db.subscriptionPayment.create({ data: { invoiceId, amount: inv.amount, method, reference: reference.trim(), note: note?.trim() || null } });
  await auditTenant({ tenantId, userId: user.id, userName: user.name, action: "billing.payment.submit", entityType: "SubscriptionInvoice", entityId: invoiceId, details: { reference, method } });
}

/** Apply a paid invoice: activate and extend the subscription; apply any plan change. */
async function applyPaidInvoice(tx: Tx, invoiceId: string) {
  const inv = await tx.subscriptionInvoice.update({ where: { id: invoiceId }, data: { status: "PAID", paidAt: new Date() }, include: { plan: true } });
  const sub = await tx.subscription.findUniqueOrThrow({ where: { id: inv.subscriptionId } });
  const planChanged = inv.planId && (inv.planId !== sub.planId || inv.billingCycle !== sub.billingCycle);
  await tx.subscription.update({
    where: { id: sub.id },
    data: {
      status: "ACTIVE", trialEndsAt: null, currentPeriodStart: inv.periodStart, currentPeriodEnd: inv.periodEnd,
      ...(planChanged && inv.plan && inv.billingCycle
        ? { planId: inv.planId!, billingCycle: inv.billingCycle, price: priceForCycle(inv.plan, inv.billingCycle) as never, discountPct: 0 }
        : {}),
    },
  });
}

export async function confirmPayment(adminId: string, paymentId: string) {
  await db.$transaction(async (tx) => {
    const p = await tx.subscriptionPayment.findUnique({ where: { id: paymentId }, include: { invoice: true } });
    if (!p || p.status !== "PENDING") throw new UserError("Payment is not pending.");
    if (p.invoice.status !== "ISSUED") throw new UserError("Invoice is not open.");
    await tx.subscriptionPayment.update({ where: { id: p.id }, data: { status: "CONFIRMED", confirmedById: adminId, confirmedAt: new Date() } });
    await applyPaidInvoice(tx, p.invoiceId);
    await auditPlatform({ actorId: adminId, action: "payment.confirm", targetType: "Tenant", targetId: p.invoice.tenantId, details: { invoice: p.invoice.number, reference: p.reference } }, tx);
  });
}

export async function rejectPayment(adminId: string, paymentId: string, reason: string) {
  const p = await db.subscriptionPayment.findUnique({ where: { id: paymentId }, include: { invoice: true } });
  if (!p || p.status !== "PENDING") throw new UserError("Payment is not pending.");
  await db.subscriptionPayment.update({ where: { id: p.id }, data: { status: "REJECTED", confirmedById: adminId, confirmedAt: new Date(), note: reason || p.note } });
  await auditPlatform({ actorId: adminId, action: "payment.reject", targetType: "Tenant", targetId: p.invoice.tenantId, details: { invoice: p.invoice.number, reason } });
}

/** Platform staff record a payment received directly (e.g. bank statement). */
export async function recordManualPayment(adminId: string, invoiceId: string, method: PaymentMethod, reference: string) {
  await db.$transaction(async (tx) => {
    const inv = await tx.subscriptionInvoice.findUnique({ where: { id: invoiceId } });
    if (!inv || inv.status !== "ISSUED") throw new UserError("Invoice is not open.");
    await tx.subscriptionPayment.create({
      data: { invoiceId, amount: inv.amount, method, reference: reference || "Manual", status: "CONFIRMED", confirmedById: adminId, confirmedAt: new Date() },
    });
    await applyPaidInvoice(tx, invoiceId);
    await auditPlatform({ actorId: adminId, action: "payment.record", targetType: "Tenant", targetId: inv.tenantId, details: { invoice: inv.number, reference } }, tx);
  });
}

export async function voidInvoice(adminId: string, invoiceId: string) {
  const inv = await db.subscriptionInvoice.findUnique({ where: { id: invoiceId } });
  if (!inv || inv.status !== "ISSUED") throw new UserError("Only open invoices can be voided.");
  await db.subscriptionInvoice.update({ where: { id: invoiceId }, data: { status: "VOID" } });
  await db.subscriptionPayment.updateMany({ where: { invoiceId, status: "PENDING" }, data: { status: "REJECTED" } });
  await auditPlatform({ actorId: adminId, action: "invoice.void", targetType: "Tenant", targetId: inv.tenantId, details: { number: inv.number } });
}
