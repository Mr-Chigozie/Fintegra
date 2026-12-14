"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { createSession, destroySession, hashPassword, validatePasswordStrength, verifyPasswordOrDummy } from "@/lib/auth/session";
import { UserError, fail } from "@/lib/errors";
import { getPlatformSettings } from "@/lib/settings";
import { provisionTenant } from "@/lib/services/onboarding";
import { auditPlatform } from "@/lib/audit";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function tenantLogin(form: FormData) {
  const slug = str(form, "company").toLowerCase();
  const email = str(form, "email").toLowerCase();
  const password = String(form.get("password") ?? "");
  const tenant = await db.tenant.findUnique({ where: { slug } });
  const user = tenant ? await db.user.findUnique({ where: { tenantId_email: { tenantId: tenant.id, email } } }) : null;
  const ok = await verifyPasswordOrDummy(password, user?.active ? user.passwordHash : undefined);
  if (!tenant || !user || !ok) redirect(`/login?company=${encodeURIComponent(slug)}&error=${encodeURIComponent("Incorrect company code, email or password.")}`);
  await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await db.auditLog.create({ data: { tenantId: tenant.id, userId: user.id, userName: user.name, action: "user.login" } });
  await createSession({ kind: "tenant", uid: user.id, tid: tenant.id });
  redirect("/app");
}

export async function platformLogin(form: FormData) {
  const email = str(form, "email").toLowerCase();
  const password = String(form.get("password") ?? "");
  const user = await db.platformUser.findUnique({ where: { email } });
  const ok = await verifyPasswordOrDummy(password, user?.active ? user.passwordHash : undefined);
  if (!user || !ok) redirect("/admin/login?error=" + encodeURIComponent("Incorrect email or password."));
  await db.platformUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await auditPlatform({ actorId: user.id, action: "login" });
  await createSession({ kind: "platform", uid: user.id });
  redirect("/admin");
}

export async function logout() {
  await destroySession();
  redirect("/");
}

const RegisterSchema = z.object({
  companyName: z.string().min(2, "Enter the company name.").max(120),
  slug: z.string().min(3, "Company code must be at least 3 characters.").max(32),
  rcNumber: z.string().max(40).optional(),
  tin: z.string().max(40).optional(),
  businessType: z.string().min(1),
  reportingFramework: z.enum(["IFRS", "IFRS_FOR_SMES"]),
  baseCurrency: z.string().length(3),
  fyStartMonth: z.coerce.number().int().min(1).max(12),
  planId: z.string().min(1, "Choose a plan."),
  billingCycle: z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]),
  adminName: z.string().min(2, "Enter your name."),
  adminEmail: z.string().email("Enter a valid email address."),
  password: z.string(),
});

export async function registerCompany(form: FormData) {
  let target: string;
  try {
    const settings = await getPlatformSettings();
    if (!settings.allowSelfRegistration) throw new UserError("Self-registration is currently closed. Please contact sales.");
    const parsed = RegisterSchema.safeParse(Object.fromEntries(form));
    if (!parsed.success) throw new UserError(parsed.error.issues[0].message);
    const v = parsed.data;
    const pwErr = validatePasswordStrength(v.password);
    if (pwErr) throw new UserError(pwErr);
    if (v.password !== String(form.get("confirm") ?? "")) throw new UserError("Passwords do not match.");
    const plan = await db.plan.findFirst({ where: { id: v.planId, isActive: true, isPublic: true, isCustom: false } });
    if (!plan) throw new UserError("Choose an available plan.");

    const { tenant, admin } = await provisionTenant({
      ...v, adminPasswordHash: await hashPassword(v.password), graceDays: settings.defaultGraceDays,
    });
    await auditPlatform({ action: "tenant.self_register", targetType: "Tenant", targetId: tenant.id, details: { slug: tenant.slug, plan: plan.code } });
    await createSession({ kind: "tenant", uid: admin.id, tid: tenant.id });
    target = "/app?ok=" + encodeURIComponent(`Welcome! ${tenant.name} is ready. Your company code is "${tenant.slug}".`);
  } catch (e) {
    fail("/register", e);
  }
  redirect(target);
}
