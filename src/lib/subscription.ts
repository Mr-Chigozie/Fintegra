/**
 * Subscription → access-level rules (pure, unit-tested).
 *
 *  FULL       trial or paid period current, or within grace period
 *  READ_ONLY  after grace period, or cancelled: customers can still view and
 *             export their financial records, but cannot post
 *  BLOCKED    suspended by the platform (e.g. abuse) or tenant closed
 *
 * Financial records are never deleted or withheld because a subscription lapsed.
 */
export type AccessLevel = "FULL" | "READ_ONLY" | "BLOCKED";

export interface SubscriptionLike {
  status: "TRIAL" | "ACTIVE" | "PAST_DUE" | "SUSPENDED" | "CANCELLED";
  trialEndsAt: Date | null;
  currentPeriodEnd: Date;
  graceDays: number;
}

const DAY = 86_400_000;

export interface AccessInfo {
  level: AccessLevel;
  reason: string;
  /** Effective expiry (trial end or period end) */
  expiresAt: Date | null;
  /** Last day of full access including grace */
  graceEndsAt: Date | null;
  daysLeft: number | null;
}

export function accessFor(sub: SubscriptionLike | null, tenantStatus: "ACTIVE" | "SUSPENDED" | "CLOSED", now = new Date()): AccessInfo {
  const none = { expiresAt: null, graceEndsAt: null, daysLeft: null };
  if (tenantStatus !== "ACTIVE") return { level: "BLOCKED", reason: `Company account is ${tenantStatus.toLowerCase()}.`, ...none };
  if (!sub) return { level: "READ_ONLY", reason: "No subscription on file.", ...none };
  if (sub.status === "SUSPENDED") return { level: "BLOCKED", reason: "Subscription suspended by the platform administrator.", ...none };

  const expiresAt = sub.status === "TRIAL" && sub.trialEndsAt ? sub.trialEndsAt : sub.currentPeriodEnd;
  const graceEndsAt = new Date(expiresAt.getTime() + sub.graceDays * DAY);
  const daysLeft = Math.ceil((expiresAt.getTime() - now.getTime()) / DAY);
  const info = { expiresAt, graceEndsAt, daysLeft };

  if (sub.status === "CANCELLED") return { level: "READ_ONLY", reason: "Subscription cancelled — records are read-only and exportable.", ...info };
  if (now <= expiresAt) {
    return { level: "FULL", reason: sub.status === "TRIAL" ? "Free trial" : "Active subscription", ...info };
  }
  if (now <= graceEndsAt) {
    return { level: "FULL", reason: `Payment overdue — grace period ends ${graceEndsAt.toDateString()}.`, ...info };
  }
  return { level: "READ_ONLY", reason: "Subscription expired — renew to resume posting. Records remain viewable and exportable.", ...info };
}

/** Add one billing cycle to a date. */
export function addCycle(from: Date, cycle: "MONTHLY" | "QUARTERLY" | "ANNUAL"): Date {
  const d = new Date(from);
  const months = cycle === "MONTHLY" ? 1 : cycle === "QUARTERLY" ? 3 : 12;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export function priceForCycle(plan: { monthlyPrice: unknown; quarterlyPrice: unknown; annualPrice: unknown }, cycle: "MONTHLY" | "QUARTERLY" | "ANNUAL") {
  return cycle === "MONTHLY" ? plan.monthlyPrice : cycle === "QUARTERLY" ? plan.quarterlyPrice : plan.annualPrice;
}
