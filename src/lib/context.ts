import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import type { PlatformRole } from "@prisma/client";
import { db } from "./db";
import { readSession } from "./auth/session";
import { accessFor, type AccessInfo } from "./subscription";
import { ALWAYS_ON, type ModuleKey } from "./modules";
import { effectivePermissions, type Permission } from "./permissions";
import { UserError } from "./errors";

// ─────────────────────────── Platform (SaaS owner) ───────────────────────────

export const getPlatformUser = cache(async () => {
  const s = await readSession();
  if (!s || s.kind !== "platform") return null;
  const user = await db.platformUser.findUnique({ where: { id: s.uid } });
  return user?.active ? user : null;
});

export async function requirePlatformUser(roles?: PlatformRole[]) {
  const user = await getPlatformUser();
  if (!user) redirect("/admin/login");
  if (roles && !roles.includes(user.role)) redirect("/admin?error=" + encodeURIComponent("Your platform role does not allow that."));
  return user;
}

// ─────────────────────────── Tenant (customer company) ───────────────────────────

export interface TenantContext {
  user: { id: string; name: string; email: string; roleName: string; roleId: string };
  tenant: NonNullable<Awaited<ReturnType<typeof loadTenant>>>;
  permissions: Set<Permission>;
  modules: Set<ModuleKey>;
  access: AccessInfo;
  maxUsers: number | null;
  maxBranches: number | null;
}

async function loadTenant(id: string) {
  return db.tenant.findUnique({ where: { id }, include: { subscription: { include: { plan: true } } } });
}

/**
 * The ONLY source of tenantId for tenant pages and actions. It comes from the
 * signed session and is re-checked against the database on every request,
 * never from form input or URLs.
 */
export const getTenantContext = cache(async (): Promise<TenantContext | null> => {
  const s = await readSession();
  if (!s || s.kind !== "tenant") return null;
  const user = await db.user.findFirst({ where: { id: s.uid, tenantId: s.tid, active: true }, include: { role: true } });
  if (!user) return null;
  const tenant = await loadTenant(s.tid);
  if (!tenant) return null;
  const sub = tenant.subscription;
  const modules = new Set<ModuleKey>([...ALWAYS_ON, ...((sub?.plan.modules ?? []) as ModuleKey[]), ...((sub?.extraModules ?? []) as ModuleKey[])]);
  return {
    user: { id: user.id, name: user.name, email: user.email, roleName: user.role.name, roleId: user.roleId },
    tenant,
    permissions: new Set(effectivePermissions(user.role)),
    modules,
    access: accessFor(sub, tenant.status),
    maxUsers: sub?.maxUsersOverride ?? sub?.plan.maxUsers ?? null,
    maxBranches: sub?.maxBranchesOverride ?? sub?.plan.maxBranches ?? null,
  };
});

export async function requireTenant(permission?: Permission): Promise<TenantContext> {
  const ctx = await getTenantContext();
  if (!ctx) redirect("/login");
  if (ctx.access.level === "BLOCKED") redirect("/blocked");
  if (permission && !ctx.permissions.has(permission)) redirect("/app?error=" + encodeURIComponent("You do not have permission to view that page."));
  return ctx;
}

/** For server actions that change data. */
export async function requireTenantWrite(permission: Permission, module?: ModuleKey): Promise<TenantContext> {
  const ctx = await getTenantContext();
  if (!ctx) redirect("/login");
  if (!ctx.permissions.has(permission)) throw new UserError("You do not have permission to do that.");
  if (ctx.access.level !== "FULL") throw new UserError(`Read-only access: ${ctx.access.reason}`);
  if (module && !ctx.modules.has(module)) throw new UserError("That feature is not included in your subscription plan.");
  return ctx;
}

export function can(ctx: TenantContext, p: Permission) {
  return ctx.permissions.has(p);
}
