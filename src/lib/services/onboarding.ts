import { db } from "../db";
import { UserError } from "../errors";
import { DEFAULT_CHART_OF_ACCOUNTS } from "../accounting/default-coa";
import { SYSTEM_ROLES } from "../permissions";
import { addCycle, priceForCycle } from "../subscription";
import { createFiscalYearTx, fiscalYearStart } from "./periods";
import type { BillingCycle, ReportingFramework } from "@prisma/client";

export interface NewCompanyInput {
  companyName: string;
  slug: string;
  rcNumber?: string;
  tin?: string;
  businessType: string;
  reportingFramework: ReportingFramework;
  baseCurrency: string;
  fyStartMonth: number;
  email?: string;
  phone?: string;
  address?: string;
  planId: string;
  billingCycle: BillingCycle;
  adminName: string;
  adminEmail: string;
  adminPasswordHash: string;
  /** Platform-created tenants may skip the trial and start active */
  startActive?: boolean;
  graceDays: number;
  trialDays?: number;
}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

/**
 * Provision a complete, isolated company workspace in one transaction:
 * tenant, subscription, roles, administrator, chart of accounts and the
 * current fiscal year with 12 open monthly periods.
 */
export async function provisionTenant(input: NewCompanyInput) {
  const slug = input.slug.toLowerCase().trim();
  if (!SLUG_RE.test(slug)) throw new UserError("Company code must be 3–32 characters: lowercase letters, numbers and hyphens.");
  if (await db.tenant.findUnique({ where: { slug } })) throw new UserError("That company code is taken. Choose another.");

  const plan = await db.plan.findFirst({ where: { id: input.planId, isActive: true } });
  if (!plan) throw new UserError("Select a valid subscription plan.");

  const now = new Date();
  const trialDays = input.trialDays ?? plan.trialDays;
  const trialEndsAt = new Date(now.getTime() + trialDays * 86_400_000);

  return db.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        slug, name: input.companyName.trim(), legalName: input.companyName.trim(),
        rcNumber: input.rcNumber || null, tin: input.tin || null, businessType: input.businessType,
        reportingFramework: input.reportingFramework, baseCurrency: input.baseCurrency, fyStartMonth: input.fyStartMonth,
        email: input.email || input.adminEmail, phone: input.phone || null, address: input.address || null,
      },
    });

    await tx.subscription.create({
      data: {
        tenantId: tenant.id, planId: plan.id, billingCycle: input.billingCycle,
        status: input.startActive ? "ACTIVE" : "TRIAL",
        price: priceForCycle(plan, input.billingCycle) as never,
        trialEndsAt: input.startActive ? null : trialEndsAt,
        currentPeriodStart: now,
        currentPeriodEnd: input.startActive ? addCycle(now, input.billingCycle) : trialEndsAt,
        graceDays: input.graceDays,
      },
    });

    const roles = await Promise.all(
      SYSTEM_ROLES.map((r) => tx.role.create({ data: { tenantId: tenant.id, name: r.name, description: r.description, permissions: r.permissions, isSystem: true } })),
    );

    const admin = await tx.user.create({
      data: {
        tenantId: tenant.id, email: input.adminEmail.toLowerCase().trim(), name: input.adminName.trim(),
        passwordHash: input.adminPasswordHash, roleId: roles[0].id,
      },
    });

    await tx.account.createMany({
      data: DEFAULT_CHART_OF_ACCOUNTS.map((a) => ({ tenantId: tenant.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype, isSystem: a.isSystem ?? false })),
    });

    await tx.branch.create({ data: { tenantId: tenant.id, code: "HQ", name: "Head Office" } });
    await createFiscalYearTx(tx, tenant.id, fiscalYearStart(now, input.fyStartMonth));

    await tx.auditLog.create({
      data: { tenantId: tenant.id, userId: admin.id, userName: admin.name, action: "company.create", entityType: "Tenant", entityId: tenant.id, details: { plan: plan.code } },
    });
    return { tenant, admin };
  }, { timeout: 30_000 });
}
