/**
 * One-off upgrade for databases created before the enterprise modules.
 * Run after `prisma db push` and `npm run db:harden`. Idempotent.
 *
 *   npm run db:upgrade
 *
 * 1. Adds the new modules to the Enterprise plan (other plans are a commercial
 *    decision: enable modules per plan or per company in the admin console).
 * 2. Creates system roles that did not exist when each company was provisioned.
 * 3. With SEED_DEMO_TENANT=true, enables every module for the demo company.
 */
import { PrismaClient } from "@prisma/client";
import { SYSTEM_ROLES } from "../src/lib/permissions";

const NEW_MODULES = ["receivables", "payables", "banking", "budgets", "payroll", "integrations", "import", "tax", "report_designer", "consolidation"];
const db = new PrismaClient();

async function main() {
  const ent = await db.plan.findUnique({ where: { code: "enterprise" } });
  if (ent) {
    const modules = [...new Set([...ent.modules, ...NEW_MODULES])];
    if (modules.length !== ent.modules.length) {
      await db.plan.update({ where: { id: ent.id }, data: { modules } });
      console.log(`Enterprise plan: added ${NEW_MODULES.filter((m) => !ent.modules.includes(m)).join(", ")}`);
    }
  }

  for (const t of await db.tenant.findMany({ include: { roles: true } })) {
    for (const r of SYSTEM_ROLES) {
      if (t.roles.some((x) => x.name === r.name)) continue;
      await db.role.create({ data: { tenantId: t.id, name: r.name, description: r.description, permissions: r.permissions, isSystem: true } });
      console.log(`${t.slug}: created role ${r.name}`);
    }
  }

  if (process.env.SEED_DEMO_TENANT === "true") {
    const sub = await db.subscription.findFirst({ where: { tenant: { slug: "demo" } } });
    if (sub) {
      await db.subscription.update({ where: { id: sub.id }, data: { extraModules: [...new Set([...sub.extraModules, ...NEW_MODULES])] } });
      console.log("demo: all enterprise modules enabled");
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
