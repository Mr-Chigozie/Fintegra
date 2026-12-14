/**
 * Integration check against a live database (run after db:setup with SEED_DEMO_TENANT=true):
 *   npx tsx scripts/integrity-check.ts
 * Exercises the ledger rules end to end: DB triggers, posting, reversal, year close.
 */
import { PrismaClient } from "@prisma/client";
import { netBalances, loadAccounts, saveDraft, postJournal, reverseJournal, type Actor } from "../src/lib/services/ledger";
import { trialBalance, financialPosition } from "../src/lib/accounting/statements";
import { formatMoney } from "../src/lib/accounting/money";

const db = new PrismaClient();
let failures = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name} ${extra}`); if (!ok) failures++; };
async function rejects(name: string, fn: () => Promise<unknown>, pattern: RegExp) {
  try { await fn(); check(name, false, "(no error)"); }
  catch (e) { const m = (e as Error).message; check(name, pattern.test(m), pattern.test(m) ? "" : m.slice(0, 200)); }
}

async function main() {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { slug: "demo" } });
  const admin = await db.user.findFirstOrThrow({ where: { tenantId: tenant.id } });
  const actor: Actor = { tenantId: tenant.id, userId: admin.id, userName: admin.name };
  const posted = await db.journalEntry.findFirstOrThrow({ where: { tenantId: tenant.id, status: "POSTED" }, include: { lines: true } });
  const acc = Object.fromEntries((await db.account.findMany({ where: { tenantId: tenant.id } })).map((a) => [a.code, a.id]));

  await rejects("DB blocks editing a posted journal", () => db.journalEntry.update({ where: { id: posted.id }, data: { description: "tampered" } }), /LEDGER_RULE: Posted journals are immutable/);
  await rejects("DB blocks deleting a posted journal", () => db.journalEntry.delete({ where: { id: posted.id } }), /LEDGER_RULE/);
  await rejects("DB blocks changing a posted line", () => db.journalLine.update({ where: { id: posted.lines[0].id }, data: { debit: 1 } }), /LEDGER_RULE/);
  await rejects("DB blocks deleting audit records", () => db.auditLog.deleteMany({ where: { tenantId: tenant.id } }), /LEDGER_RULE/);

  const date = new Date().toISOString().slice(0, 10);
  const unbalanced = await saveDraft(actor, { date, description: "Unbalanced test", source: "MANUAL", lines: [
    { accountId: acc["6200"], debit: "1000", credit: "" }, { accountId: acc["1020"], debit: "", credit: "900" }] });
  await rejects("App rejects posting an unbalanced journal", () => postJournal(actor, unbalanced), /Total debits must equal total credits/);
  await rejects("DB rejects forcing an unbalanced journal to POSTED", () => db.journalEntry.update({ where: { id: unbalanced }, data: { status: "POSTED" } }), /does not balance|do not agree/);

  // Measure 6200 before and after, so other postings to bank charges (e.g. from the treasury module) do not affect the check
  const chargesBefore = (await netBalances(tenant.id)).get(acc["6200"]) ?? 0n;
  const good = await saveDraft(actor, { date, description: "Bank charges", source: "MANUAL", lines: [
    { accountId: acc["6200"], debit: "1,500.50", credit: "" }, { accountId: acc["1020"], debit: "", credit: "1500.50" }] });
  const num = await postJournal(actor, good);
  check("Posting assigns permanent number", /^JV-\d{6}$/.test(num), num);
  const revId = await reverseJournal(actor, good, date, "Charged in error");
  const rev = await db.journalEntry.findUniqueOrThrow({ where: { id: revId } });
  check("Reversal posted and linked", rev.status === "POSTED" && rev.reversalOfId === good);
  await rejects("Cannot reverse twice", () => reverseJournal(actor, good, date, "again"), /Already reversed/);

  const accounts = await loadAccounts(tenant.id);
  const bal = await netBalances(tenant.id);
  const tb = trialBalance(accounts, bal);
  check("Trial balance balances", tb.balanced, `${formatMoney(tb.totalDebit, "NGN")} = ${formatMoney(tb.totalCredit, "NGN")}`);
  check("Bank charges netted to nil by reversal", (bal.get(acc["6200"]) ?? 0n) === chargesBefore);
  check("Statement of financial position balances", financialPosition(accounts, bal).balanced);

  // Cross-tenant: a line pointing at another company's account
  const other = await db.tenant.create({ data: { slug: `x-${Date.now()}`, name: "Other Co" } });
  const otherAcc = await db.account.create({ data: { tenantId: other.id, code: "9999", name: "Foreign", type: "ASSET", subtype: "CASH_AND_BANK" } });
  await rejects("DB rejects a line using another company's account", () => db.journalLine.create({ data: { tenantId: tenant.id, journalEntryId: unbalanced, lineNo: 9, accountId: otherAcc.id, debit: 1 } }), /different company/);
  await rejects("App rejects another company's account", () => saveDraft(actor, { date, description: "x", source: "MANUAL", lines: [
    { accountId: otherAcc.id, debit: "1", credit: "" }, { accountId: acc["1020"], debit: "", credit: "1" }] }), /select a valid account/);
  await db.account.delete({ where: { id: otherAcc.id } });
  await db.tenant.delete({ where: { id: other.id } });
  await db.journalEntry.delete({ where: { id: unbalanced } });

  await yearEndCloseCheck();

  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll integrity checks passed");
  process.exitCode = failures ? 1 : 0;
}
main().finally(() => db.$disconnect());

/** Year-end close on a throwaway company: prior year, transactions, close, verify, clean up. */
async function yearEndCloseCheck() {
  const { provisionTenant } = await import("../src/lib/services/onboarding");
  const { createPriorFiscalYear, closeFiscalYear } = await import("../src/lib/services/periods");
  const { incomeStatement } = await import("../src/lib/accounting/statements");
  const plan = await db.plan.findFirstOrThrow({ where: { code: "business" } });
  const { tenant, admin } = await provisionTenant({
    companyName: "Self-test Ltd", slug: `selftest-${Date.now()}`, businessType: "GENERAL", reportingFramework: "IFRS_FOR_SMES",
    baseCurrency: "NGN", fyStartMonth: 1, planId: plan.id, billingCycle: "MONTHLY", adminName: "Tester",
    adminEmail: "t@selftest.test", adminPasswordHash: "x", graceDays: 7,
  });
  try {
    const actor: Actor = { tenantId: tenant.id, userId: admin.id, userName: admin.name };
    const prior = await createPriorFiscalYear(actor);
    const acc = Object.fromEntries((await db.account.findMany({ where: { tenantId: tenant.id } })).map((a) => [a.code, a.id]));
    const y = prior.startDate.getUTCFullYear();
    const post = async (date: string, lines: [string, string, string][]) =>
      postJournal(actor, await saveDraft(actor, { date, description: "test", source: "MANUAL", lines: lines.map(([c, d, cr]) => ({ accountId: acc[c], debit: d, credit: cr })) }));
    await post(`${y}-01-05`, [["1020", "1000000", ""], ["3000", "", "1000000"]]);
    await post(`${y}-06-10`, [["1020", "750000", ""], ["4010", "", "750000"]]);
    await post(`${y}-07-15`, [["6000", "300000", ""], ["1020", "", "300000"]]);
    await db.accountingPeriod.updateMany({ where: { fiscalYearId: prior.id }, data: { status: "LOCKED" } }); // close must work even when locked

    await closeFiscalYear(actor, prior.id);
    const fy = await db.fiscalYear.findUniqueOrThrow({ where: { id: prior.id }, include: { periods: true } });
    check("Year close: year and all periods closed", fy.status === "CLOSED" && fy.periods.every((p) => p.status === "CLOSED"));
    const accounts = await loadAccounts(tenant.id);
    const atEnd = await netBalances(tenant.id, { to: prior.endDate });
    const pl = accounts.filter((a) => a.type === "INCOME" || a.type === "EXPENSE").every((a) => (atEnd.get(a.id) ?? 0n) === 0n);
    check("Year close: income and expense accounts nil after close", pl);
    check("Year close: retained earnings credited with ₦450,000 profit", atEnd.get(acc["3100"]) === -45_000_000n);
    check("Year close: SoFP still balances", financialPosition(accounts, atEnd).balanced);
    const movement = await netBalances(tenant.id, { from: prior.startDate, to: prior.endDate, excludeClosing: true });
    check("Year close: P&L for the closed year still reports ₦450,000", incomeStatement(accounts, movement).profitForPeriod === 45_000_000n);
    await rejects("Cannot post into a closed year", () => saveDraft(actor, { date: `${y}-08-01`, description: "late", source: "MANUAL", lines: [
      { accountId: acc["6200"], debit: "1", credit: "" }, { accountId: acc["1020"], debit: "", credit: "1" }] }), /closed/);
  } finally {
    // Test data only: lift the immutability triggers to remove the throwaway company
    const t = tenant.id;
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "JournalEntry" DISABLE TRIGGER journal_guard`);
      await tx.$executeRawUnsafe(`ALTER TABLE "JournalLine" DISABLE TRIGGER line_guard`);
      await tx.$executeRawUnsafe(`ALTER TABLE "AuditLog" DISABLE TRIGGER audit_append_only`);
      for (const table of ["AuditLog", "JournalLine", "JournalEntry", "AccountingPeriod", "FiscalYear", "Account", "User", "Role", "Branch", "DocumentSequence", "Subscription"]) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, t);
      }
      await tx.$executeRawUnsafe(`DELETE FROM "Tenant" WHERE id = $1`, t);
      await tx.$executeRawUnsafe(`ALTER TABLE "JournalEntry" ENABLE TRIGGER journal_guard`);
      await tx.$executeRawUnsafe(`ALTER TABLE "JournalLine" ENABLE TRIGGER line_guard`);
      await tx.$executeRawUnsafe(`ALTER TABLE "AuditLog" ENABLE TRIGGER audit_append_only`);
    }, { timeout: 30_000 });
  }
}
