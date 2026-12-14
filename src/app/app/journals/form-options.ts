import { db } from "@/lib/db";
import type { TenantContext } from "@/lib/context";
import { USER_SOURCES } from "@/lib/services/ledger";
import { SOURCE_LABELS } from "@/lib/reference";

export async function journalFormOptions(ctx: TenantContext) {
  const tenantId = ctx.tenant.id;
  const showDimensions = ctx.modules.has("dimensions");
  const [accounts, branches, departments, costCentres] = await Promise.all([
    db.account.findMany({ where: { tenantId, isActive: true, isPostable: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true } }),
    showDimensions ? db.branch.findMany({ where: { tenantId, active: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }) : [],
    showDimensions ? db.department.findMany({ where: { tenantId, active: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }) : [],
    showDimensions ? db.costCentre.findMany({ where: { tenantId, active: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }) : [],
  ]);
  return {
    accounts, branches, departments, costCentres, showDimensions,
    sources: USER_SOURCES.map((s) => [s, SOURCE_LABELS[s]] as [string, string]),
    currency: ctx.tenant.baseCurrency,
    canPost: ctx.permissions.has("journal.post"),
    requireApproval: ctx.tenant.requireApproval,
  };
}
