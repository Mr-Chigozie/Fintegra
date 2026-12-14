"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import type { BillingCycle, PaymentMethod, PlatformRole, SubscriptionStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { UserError, fail } from "@/lib/errors";
import { auditPlatform } from "@/lib/audit";
import { hashPassword, validatePasswordStrength } from "@/lib/auth/session";
import { MODULES, ALWAYS_ON } from "@/lib/modules";
import { PLATFORM_DEFAULTS, getPlatformSettings, savePlatformSettings } from "@/lib/settings";
import { toDecimalString, toMinor } from "@/lib/accounting/money";
import { provisionTenant } from "@/lib/services/onboarding";
import { confirmPayment, issueInvoice, recordManualPayment, rejectPayment, voidInvoice } from "@/lib/services/billing";
import { parseDate } from "@/lib/services/ledger";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const ok = (path: string, msg: string) => redirect(`${path}${path.includes("?") ? "&" : "?"}ok=${encodeURIComponent(msg)}`);
const money = (v: string, label: string) => {
  try { const m = toMinor(v || "0"); if (m < 0n) throw new Error(); return toDecimalString(m); }
  catch { throw new UserError(`${label}: enter a valid non-negative amount.`); }
};
const optInt = (v: string) => {
  if (v === "") return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new UserError("Enter a non-negative whole number.");
  return n;
};
const moduleKeys = (f: FormData) => MODULES.map((m) => m.key).filter((k) => f.get(`mod:${k}`) === "on" || ALWAYS_ON.includes(k));

// ─────────────────────────── Plans ───────────────────────────

export async function savePlanAction(form: FormData) {
  const id = str(form, "id");
  const back = `/admin/plans/${id || "new"}`;
  try {
    const admin = await requirePlatformUser(["SUPER_ADMIN"]);
    const code = str(form, "code").toLowerCase();
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw new UserError("Code: 2–30 lowercase letters, digits or hyphens.");
    const data = {
      code, name: str(form, "name"), description: str(form, "description") || null, currency: str(form, "currency") || "NGN",
      monthlyPrice: money(str(form, "monthlyPrice"), "Monthly price"),
      quarterlyPrice: money(str(form, "quarterlyPrice"), "Quarterly price"),
      annualPrice: money(str(form, "annualPrice"), "Annual price"),
      maxUsers: optInt(str(form, "maxUsers")), maxBranches: optInt(str(form, "maxBranches")), storageMb: optInt(str(form, "storageMb")),
      trialDays: optInt(str(form, "trialDays")) ?? 14, sortOrder: optInt(str(form, "sortOrder")) ?? 0,
      modules: moduleKeys(form),
      isCustom: form.get("isCustom") === "on", isPublic: form.get("isPublic") === "on", isActive: form.get("isActive") === "on",
    };
    if (!data.name) throw new UserError("Enter a plan name.");
    if (id) {
      const before = await db.plan.findUniqueOrThrow({ where: { id } });
      await db.plan.update({ where: { id }, data });
      await auditPlatform({ actorId: admin.id, action: "plan.update", targetType: "Plan", targetId: id, details: { before: { ...before, monthlyPrice: before.monthlyPrice.toString(), quarterlyPrice: before.quarterlyPrice.toString(), annualPrice: before.annualPrice.toString() }, after: data } as never });
    } else {
      const p = await db.plan.create({ data });
      await auditPlatform({ actorId: admin.id, action: "plan.create", targetType: "Plan", targetId: p.id, details: data as never });
    }
  } catch (e) {
    fail(back, e);
  }
  ok("/admin/plans", "Plan saved. Existing subscribers keep their contracted price until their plan or price is changed.");
}

// ─────────────────────────── Tenants ───────────────────────────

export async function createTenantAction(form: FormData) {
  let id = "";
  try {
    const admin = await requirePlatformUser(["SUPER_ADMIN"]);
    const pw = String(form.get("password") ?? "");
    const pwErr = validatePasswordStrength(pw);
    if (pwErr) throw new UserError(pwErr);
    const email = str(form, "adminEmail").toLowerCase();
    if (!z.string().email().safeParse(email).success) throw new UserError("Enter a valid administrator email.");
    const settings = await getPlatformSettings();
    const { tenant } = await provisionTenant({
      companyName: str(form, "companyName"), slug: str(form, "slug"), rcNumber: str(form, "rcNumber"), tin: str(form, "tin"),
      businessType: str(form, "businessType") || "GENERAL",
      reportingFramework: str(form, "reportingFramework") === "IFRS" ? "IFRS" : "IFRS_FOR_SMES",
      baseCurrency: str(form, "baseCurrency") || "NGN", fyStartMonth: Number(str(form, "fyStartMonth")) || 1,
      planId: str(form, "planId"), billingCycle: (str(form, "billingCycle") || "MONTHLY") as BillingCycle,
      adminName: str(form, "adminName"), adminEmail: email, adminPasswordHash: await hashPassword(pw),
      startActive: form.get("startActive") === "on", graceDays: settings.defaultGraceDays,
    });
    id = tenant.id;
    await auditPlatform({ actorId: admin.id, action: "tenant.create", targetType: "Tenant", targetId: tenant.id, details: { slug: tenant.slug } });
  } catch (e) {
    fail("/admin/tenants/new", e);
  }
  ok(`/admin/tenants/${id}`, "Company created. Share the company code and administrator credentials securely.");
}

export async function updateSubscriptionAction(form: FormData) {
  const tenantId = str(form, "tenantId");
  const back = `/admin/tenants/${tenantId}`;
  try {
    const admin = await requirePlatformUser(["SUPER_ADMIN"]);
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId } });
    const plan = await db.plan.findUniqueOrThrow({ where: { id: str(form, "planId") } });
    const status = str(form, "status") as SubscriptionStatus;
    if (!["TRIAL", "ACTIVE", "PAST_DUE", "SUSPENDED", "CANCELLED"].includes(status)) throw new UserError("Invalid status.");
    const billingCycle = str(form, "billingCycle") as BillingCycle;
    if (!["MONTHLY", "QUARTERLY", "ANNUAL"].includes(billingCycle)) throw new UserError("Invalid billing cycle.");
    const discount = Number(str(form, "discountPct") || "0");
    if (!(discount >= 0 && discount <= 100)) throw new UserError("Discount must be between 0 and 100%.");
    const data = {
      planId: plan.id, billingCycle, status,
      price: money(str(form, "price"), "Contract price"), discountPct: discount.toFixed(2),
      trialEndsAt: str(form, "trialEndsAt") ? parseDate(str(form, "trialEndsAt")) : null,
      currentPeriodEnd: parseDate(str(form, "currentPeriodEnd")),
      graceDays: optInt(str(form, "graceDays")) ?? 7, autoRenew: form.get("autoRenew") === "on",
      maxUsersOverride: optInt(str(form, "maxUsersOverride")),
      maxBranchesOverride: optInt(str(form, "maxBranchesOverride")),
      extraModules: MODULES.map((m) => m.key).filter((k) => form.get(`mod:${k}`) === "on" && !plan.modules.includes(k)),
      notes: str(form, "notes") || null,
    };
    await db.subscription.update({ where: { id: sub.id }, data });
    await auditPlatform({
      actorId: admin.id, action: "subscription.update", targetType: "Tenant", targetId: tenantId,
      details: {
        before: {
          planId: sub.planId, status: sub.status, price: sub.price.toString(), currentPeriodEnd: sub.currentPeriodEnd,
          maxUsersOverride: sub.maxUsersOverride, maxBranchesOverride: sub.maxBranchesOverride, extraModules: sub.extraModules,
        },
        after: data,
      } as never,
    });
  } catch (e) {
    fail(back, e);
  }
  ok(back, "Subscription updated.");
}

export async function tenantStatusAction(form: FormData) {
  const tenantId = str(form, "tenantId");
  const status = str(form, "status") as "ACTIVE" | "SUSPENDED";
  try {
    const admin = await requirePlatformUser(["SUPER_ADMIN"]);
    if (!["ACTIVE", "SUSPENDED"].includes(status)) throw new UserError("Invalid status.");
    await db.tenant.update({ where: { id: tenantId }, data: { status } });
    await auditPlatform({ actorId: admin.id, action: `tenant.${status.toLowerCase()}`, targetType: "Tenant", targetId: tenantId, details: { reason: str(form, "reason") } });
  } catch (e) {
    fail(`/admin/tenants/${tenantId}`, e);
  }
  ok(`/admin/tenants/${tenantId}`, status === "SUSPENDED" ? "Company suspended. Its data is retained." : "Company reactivated.");
}

// ─────────────────────────── Billing ───────────────────────────

export async function billingAction(form: FormData) {
  const intent = str(form, "intent");
  const back = str(form, "back") || "/admin/payments";
  let msg = "";
  try {
    const admin = await requirePlatformUser(["SUPER_ADMIN", "BILLING"]);
    if (intent === "issue") {
      const inv = await issueInvoice({ tenantId: str(form, "tenantId"), by: { kind: "platform", id: admin.id } });
      msg = `Invoice ${inv.number} issued.`;
    } else if (intent === "confirm") {
      await confirmPayment(admin.id, str(form, "paymentId"));
      msg = "Payment confirmed; subscription extended.";
    } else if (intent === "reject") {
      await rejectPayment(admin.id, str(form, "paymentId"), str(form, "reason"));
      msg = "Payment rejected.";
    } else if (intent === "record") {
      await recordManualPayment(admin.id, str(form, "invoiceId"), (str(form, "method") || "BANK_TRANSFER") as PaymentMethod, str(form, "reference"));
      msg = "Payment recorded; subscription extended.";
    } else if (intent === "void") {
      await voidInvoice(admin.id, str(form, "invoiceId"));
      msg = "Invoice voided.";
    } else throw new UserError("Unknown action.");
  } catch (e) {
    fail(back, e);
  }
  ok(back, msg);
}

// ─────────────────────────── Platform settings & staff ───────────────────────────

export async function saveSettingsAction(form: FormData) {
  try {
    const admin = await requirePlatformUser(["SUPER_ADMIN"]);
    const values = {
      platformName: str(form, "platformName") || PLATFORM_DEFAULTS.platformName,
      tagline: str(form, "tagline"), supportEmail: str(form, "supportEmail"), supportPhone: str(form, "supportPhone"),
      defaultCurrency: str(form, "defaultCurrency") || "NGN",
      defaultTrialDays: optInt(str(form, "defaultTrialDays")) ?? 14, defaultGraceDays: optInt(str(form, "defaultGraceDays")) ?? 7,
      invoicePrefix: (str(form, "invoicePrefix") || "SUB").toUpperCase(),
      paymentInstructions: str(form, "paymentInstructions"), announcement: str(form, "announcement"),
      allowSelfRegistration: form.get("allowSelfRegistration") === "on",
    };
    await savePlatformSettings(values);
    await auditPlatform({ actorId: admin.id, action: "settings.update", details: values });
  } catch (e) {
    fail("/admin/settings", e);
  }
  ok("/admin/settings", "Platform settings saved.");
}

export async function saveStaffAction(form: FormData) {
  try {
    const admin = await requirePlatformUser(["SUPER_ADMIN"]);
    const id = str(form, "id");
    const role = str(form, "role") as PlatformRole;
    if (!["SUPER_ADMIN", "BILLING", "SUPPORT"].includes(role)) throw new UserError("Invalid role.");
    if (id) {
      const active = form.get("active") === "on";
      if (id === admin.id && (!active || role !== "SUPER_ADMIN")) throw new UserError("You cannot deactivate or demote yourself.");
      await db.platformUser.update({ where: { id }, data: { role, active } });
      await auditPlatform({ actorId: admin.id, action: "staff.update", targetType: "PlatformUser", targetId: id, details: { role, active } });
    } else {
      const email = str(form, "email").toLowerCase();
      if (!z.string().email().safeParse(email).success) throw new UserError("Enter a valid email.");
      const pw = String(form.get("password") ?? "");
      const pwErr = validatePasswordStrength(pw);
      if (pwErr) throw new UserError(pwErr);
      const u = await db.platformUser.create({ data: { email, name: str(form, "name"), role, passwordHash: await hashPassword(pw) } });
      await auditPlatform({ actorId: admin.id, action: "staff.create", targetType: "PlatformUser", targetId: u.id, details: { email, role } });
    }
  } catch (e) {
    fail("/admin/staff", e);
  }
  ok("/admin/staff", "Saved.");
}
