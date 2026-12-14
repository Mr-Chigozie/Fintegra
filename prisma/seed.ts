/**
 * Seed: first platform super admin, starter subscription plans and
 * (optionally) a demo company with a year of sample transactions.
 * Idempotent: existing records are left alone.
 *
 *   npm run db:seed
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { provisionTenant } from "../src/lib/services/onboarding";
import { postJournal, saveDraft, type Actor } from "../src/lib/services/ledger";

const db = new PrismaClient();

const ALL = ["core", "statements", "periods"];
const PLANS = [
  {
    code: "starter", name: "Starter", description: "For small businesses and sole traders getting their books in order.",
    monthlyPrice: 15000, quarterlyPrice: 42750, annualPrice: 150000, maxUsers: 3, maxBranches: 1, storageMb: 1024, sortOrder: 1,
    modules: [...ALL, "export"],
  },
  {
    code: "business", name: "Business", description: "For growing companies with a finance team and approval controls.",
    monthlyPrice: 45000, quarterlyPrice: 128250, annualPrice: 450000, maxUsers: 15, maxBranches: 5, storageMb: 10240, sortOrder: 2,
    modules: [...ALL, "export", "approvals", "dimensions"],
  },
  {
    code: "professional", name: "Professional", description: "Multi-branch organisations needing full controls and analysis.",
    monthlyPrice: 100000, quarterlyPrice: 285000, annualPrice: 1000000, maxUsers: 50, maxBranches: 25, storageMb: 51200, sortOrder: 3,
    modules: [...ALL, "export", "approvals", "dimensions", "white_label"],
  },
  {
    code: "enterprise", name: "Enterprise", description: "Groups and large organisations. Custom contract, limits and private deployment options.",
    monthlyPrice: 0, quarterlyPrice: 0, annualPrice: 0, maxUsers: null, maxBranches: null, storageMb: null, sortOrder: 4, isCustom: true,
    modules: [...ALL, "export", "approvals", "dimensions", "white_label", "receivables", "payables", "banking", "budgets", "payroll", "integrations", "import", "tax", "report_designer", "consolidation"],
  },
];

async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL ?? "admin@example.com").toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password || password.length < 10) throw new Error("Set SEED_ADMIN_PASSWORD (10+ characters) in .env");

  if (!(await db.platformUser.findUnique({ where: { email } }))) {
    await db.platformUser.create({
      data: { email, name: process.env.SEED_ADMIN_NAME ?? "Platform Administrator", passwordHash: await bcrypt.hash(password, 12), role: "SUPER_ADMIN" },
    });
    console.log(`Created platform super admin ${email}`);
  }

  for (const p of PLANS) {
    if (await db.plan.findUnique({ where: { code: p.code } })) continue;
    await db.plan.create({ data: p });
    console.log(`Created plan ${p.name}`);
  }

  if (process.env.SEED_DEMO_TENANT === "true" && !(await db.tenant.findUnique({ where: { slug: "demo" } }))) {
    await seedDemo();
  }
}

async function seedDemo() {
  const plan = await db.plan.findUniqueOrThrow({ where: { code: "business" } });
  const { tenant, admin } = await provisionTenant({
    companyName: "Demo Trading Company Ltd", slug: "demo", rcNumber: "RC0000000", tin: "00000000-0001",
    businessType: "GENERAL", reportingFramework: "IFRS_FOR_SMES", baseCurrency: "NGN", fyStartMonth: 1,
    planId: plan.id, billingCycle: "MONTHLY", adminName: "Demo Administrator", adminEmail: "admin@demo.test",
    adminPasswordHash: await bcrypt.hash("DemoPass2026", 12), graceDays: 7, trialDays: 30,
  });
  const actor: Actor = { tenantId: tenant.id, userId: admin.id, userName: admin.name };
  const acc = Object.fromEntries((await db.account.findMany({ where: { tenantId: tenant.id } })).map((a) => [a.code, a.id]));
  const year = new Date().getUTCFullYear();
  const d = (m: number, day: number) => `${year}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const today = new Date();
  const L = (code: string, debit: number, credit: number, description?: string) => ({ accountId: acc[code], debit: String(debit), credit: String(credit), description });

  const entries = [
    { date: d(1, 2), description: "Share capital subscribed and paid", source: "OPENING_BALANCE" as const, lines: [L("1020", 10_000_000, 0), L("3000", 0, 10_000_000)] },
    { date: d(1, 5), description: "Term loan drawn down — 3 years", lines: [L("1020", 5_000_000, 0), L("2500", 0, 5_000_000)] },
    { date: d(1, 10), description: "Purchase of office equipment", reference: "PO-0001", lines: [L("1530", 500_000, 0), L("1020", 0, 500_000)] },
    { date: d(1, 15), description: "Purchase of delivery van", reference: "PO-0002", lines: [L("1520", 4_000_000, 0), L("1020", 0, 4_000_000)] },
    { date: d(2, 1), description: "Inventory purchased on credit", reference: "GRN-0001", lines: [L("1200", 3_000_000, 0), L("2000", 0, 3_000_000)] },
    { date: d(2, 20), description: "Credit sales with VAT at 7.5%", reference: "INV-0001", lines: [L("1100", 6_450_000, 0), L("4000", 0, 6_000_000), L("2200", 0, 450_000)] },
    { date: d(2, 20), description: "Cost of goods sold", lines: [L("5000", 2_400_000, 0), L("1200", 0, 2_400_000)] },
    { date: d(3, 15), description: "Receipts from customers", lines: [L("1020", 4_000_000, 0), L("1100", 0, 4_000_000)] },
    { date: d(3, 31), description: "Payment to suppliers", lines: [L("2000", 2_000_000, 0), L("1020", 0, 2_000_000)] },
    { date: d(4, 30), description: "Salaries for the period", lines: [L("6000", 1_200_000, 0), L("1020", 0, 1_200_000)] },
    { date: d(5, 1), description: "Office rent paid — 12 months", lines: [L("6100", 1_200_000, 0), L("1020", 0, 1_200_000)] },
    { date: d(6, 30), description: "Electricity and diesel accrued", source: "ACCRUAL" as const, lines: [L("6110", 150_000, 0), L("2100", 0, 150_000)] },
  ].filter((e) => new Date(`${e.date}T00:00:00Z`) <= today);

  for (const e of entries) {
    const id = await saveDraft(actor, { reference: undefined, source: "MANUAL", ...e });
    await postJournal(actor, id);
  }
  console.log(`Created demo company "demo" (admin@demo.test / DemoPass2026) with ${entries.length} posted journals`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
