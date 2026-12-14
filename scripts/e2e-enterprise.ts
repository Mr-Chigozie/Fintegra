/**
 * End-to-end check of the enterprise modules against a live database with the
 * demo company (npm run db:setup with SEED_DEMO_TENANT=true, then db:upgrade).
 * Creates its own records under a unique run tag; safe to repeat on a test DB.
 * NEVER run against production.
 *
 *   npx tsx --env-file=.env scripts/e2e-enterprise.ts
 */
import { db } from "../src/lib/db";
import { toMinor } from "../src/lib/accounting/money";
import { isoDate, loadAccounts, netBalances, reverseJournal, type Actor } from "../src/lib/services/ledger";
import { trialBalance } from "../src/lib/accounting/statements";
import { approveDocument, cancelPostedDocument, cancelPostedSettlement, createSettlement, saveDocument, submitDocument } from "../src/lib/services/subledger";
import { createBudget, saveBudgetLines, submitBudget } from "../src/lib/services/budget-workflow";
import { budgetVsActual } from "../src/lib/services/budgets";
import { autoReconcile, cashForecast, createBankAccount, importStatement, postStatementLine, reconciliation } from "../src/lib/services/treasury";
import { payNetSalaries, preparePayRun, saveEmployee, submitPayRun } from "../src/lib/services/payroll";
import { authenticateKey, createApiKey, documentFromApi, postFromApi, savePostingRule } from "../src/lib/services/integration";
import { runImport } from "../src/lib/services/import";
import { approvalInbox } from "../src/lib/services/approvals";

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` → ${JSON.stringify(detail, (_, v) => (typeof v === "bigint" ? v.toString() : v))}` : ""}`);
};
async function expectError(label: string, fn: () => Promise<unknown>, re: RegExp) {
  try { await fn(); check(false, label, "no error thrown"); } catch (e) { check(re.test((e as Error).message), label, (e as Error).message); }
}

async function main() {
  const tag = Date.now().toString(36).toUpperCase().slice(-5);
  const t = await db.tenant.findUniqueOrThrow({ where: { slug: "demo" } });
  const admin = await db.user.findFirstOrThrow({ where: { tenantId: t.id }, include: { role: true } });
  const A: Actor = { tenantId: t.id, userId: admin.id, userName: admin.name };
  const approverRole = await db.role.findFirstOrThrow({ where: { tenantId: t.id, name: "Approver" } });
  const approverUser = await db.user.create({ data: { tenantId: t.id, email: `approver-${tag}@demo.test`, name: "Test Approver", passwordHash: "x", roleId: approverRole.id } });
  const AP = { tenantId: t.id, userId: approverUser.id, userName: approverUser.name, roleId: approverRole.id };
  const ADMIN = { ...A, roleId: admin.roleId };
  const acc = Object.fromEntries((await db.account.findMany({ where: { tenantId: t.id } })).map((a) => [a.code, a.id]));
  const today = isoDate(new Date());

  // Departments (hierarchy)
  const fin = await db.department.create({ data: { tenantId: t.id, code: `F${tag}`, name: "Finance" } });
  const ops = await db.department.create({ data: { tenantId: t.id, code: `O${tag}`, name: "Operations", parentId: fin.id } });

  // Approval matrix: every bill needs the Approver role; payments ≥ 1,000,000 too
  await db.approvalRule.updateMany({ where: { tenantId: t.id }, data: { active: false } });
  await db.approvalRule.create({ data: { tenantId: t.id, docType: "BILL", level: 1, minAmount: "0", roleId: approverRole.id } });
  await db.approvalRule.create({ data: { tenantId: t.id, docType: "PAYMENT", level: 1, minAmount: "1000000", roleId: approverRole.id } });

  // Budget with BLOCK control: 1,000,000 for power costs in Operations
  const fy = await db.fiscalYear.findFirstOrThrow({ where: { tenantId: t.id, startDate: { lte: new Date() }, endDate: { gte: new Date() } } });
  const budgetId = await createBudget(A, { fiscalYearId: fy.id, name: `Budget ${tag}`, control: "BLOCK" });
  await saveBudgetLines(A, budgetId, [{ accountId: acc["6110"], departmentId: ops.id, amount: "1000000" }]);
  check((await submitBudget(A, budgetId)).includes("approved"), "budget approves directly when no BUDGET rule applies");

  // Supplier bill → approval matrix → posted
  const supplier = await db.party.create({ data: { tenantId: t.id, kind: "SUPPLIER", code: `S${tag}`, name: "Diesel Supplier Ltd" } });
  const line = (amount: string) => ({ accountId: acc["6110"], departmentId: ops.id, description: "Diesel", quantity: "1", unitPrice: amount, taxRateBp: 750 });
  const billId = await saveDocument(A, "BILL", { partyId: supplier.id, date: today, description: "Diesel for generators", lines: [line("600000")] });
  check((await submitDocument(A, billId)).message.includes("approval"), "bill waits for approval");
  check((await approvalInbox(t.id, approverRole.id)).some((i) => i.id === billId && i.mine), "bill appears in the approver's inbox");
  await expectError("admin cannot approve a level that belongs to the Approver role", () => approveDocument(ADMIN, billId), /different role/);
  check((await approveDocument(AP, billId)).includes("posted"), "approver approves and the bill posts");
  const bill = await db.partyDocument.findUniqueOrThrow({ where: { id: billId } });
  check(bill.status === "POSTED" && toMinor(bill.total) === toMinor("645000"), "bill total includes 7.5% VAT", bill.total.toString());

  // Budget control blocks a second bill beyond what is available (1,000,000 − 600,000)
  const bill2 = await saveDocument(A, "BILL", { partyId: supplier.id, date: today, description: "More diesel", lines: [line("500000")] });
  await expectError("budget control blocks overspend", () => submitDocument(A, bill2), /Budget control/);
  const bva = await budgetVsActual(t.id, budgetId, new Date());
  check(bva!.rows[0].actual === toMinor("600000") && bva!.rows[0].available === toMinor("400000"), "budget vs actual shows 600,000 used, 400,000 available", bva!.rows[0]);

  // Treasury: bank account, supplier payment with WHT
  const bank = await db.bankAccount.findFirst({ where: { tenantId: t.id, accountId: acc["1020"] } }) ?? await createBankAccount(A, { name: "Main account", accountId: acc["1020"] });
  const pay = await createSettlement(A, { kind: "PAYMENT", partyId: supplier.id, bankAccountId: bank.id, date: today, wht: "30000", allocations: [{ documentId: billId, amount: "645000" }] });
  check(pay.message.includes("posted"), "payment below 1,000,000 posts without approval", pay.message);
  check((await db.partyDocument.findUniqueOrThrow({ where: { id: billId } })).status === "PAID", "bill is marked paid");
  const payJ = await db.journalEntry.findFirstOrThrow({ where: { tenantId: t.id, externalRef: `settlement:${pay.id}` }, include: { lines: true } });
  check(toMinor(payJ.lines.find((l) => l.accountId === acc["1020"])!.credit) === toMinor("615000"), "bank is credited net of 30,000 WHT");

  // Revenue: invoice, partial receipt, cancellations
  const customer = await db.party.create({ data: { tenantId: t.id, kind: "CUSTOMER", code: `C${tag}`, name: "Distribution Company Plc" } });
  const invId = await saveDocument(A, "INVOICE", { partyId: customer.id, date: today, description: "Energy invoice", lines: [{ accountId: acc["4000"], description: "Energy", quantity: "100", unitPrice: "10000", taxRateBp: 750 }] });
  check((await submitDocument(A, invId)).message.includes("Posted"), "invoice posts when no INVOICE rule applies");
  const rec = await createSettlement(A, { kind: "RECEIPT", partyId: customer.id, bankAccountId: bank.id, date: today, wht: "0", allocations: [{ documentId: invId, amount: "500000" }] });
  await expectError("over-allocation is rejected", () => createSettlement(A, { kind: "RECEIPT", partyId: customer.id, bankAccountId: bank.id, date: today, wht: "0", allocations: [{ documentId: invId, amount: "600000" }] }), /exceeds/);
  await expectError("a paid invoice cannot be cancelled", () => cancelPostedDocument(A, invId, today, "test"), /receipts or payments first/);
  const invJ = await db.journalEntry.findFirstOrThrow({ where: { tenantId: t.id, externalRef: `doc:${invId}` } });
  await expectError("subledger journals cannot be reversed from the journal screen", () => reverseJournal(A, invJ.id, today, "test"), /Cancel it from that document/);
  await cancelPostedSettlement(A, rec.id, today, "bounced");
  check(toMinor((await db.partyDocument.findUniqueOrThrow({ where: { id: invId } })).amountPaid) === 0n, "cancelling the receipt reopens the invoice");
  await cancelPostedDocument(A, invId, today, "issued in error");
  check((await db.partyDocument.findUniqueOrThrow({ where: { id: invId } })).status === "VOID", "invoice cancelled by reversal");

  // Payroll
  await saveEmployee(A, { staffNo: `E${tag}`, name: "Ada Obi", departmentId: fin.id, basic: "450000", housing: "150000", transport: "60000", otherAllowances: "40000", annualRent: "1800000", nhfMember: true });
  const n = await db.payRun.count({ where: { tenantId: t.id } });
  const runId = await preparePayRun(A, `${2090 + Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`, today);
  check((await submitPayRun(A, runId)).includes("posted"), "pay run posts when no PAYROLL rule applies");
  const run = await db.payRun.findUniqueOrThrow({ where: { id: runId } });
  check(toMinor(run.gross) - toMinor(run.pensionEmployee) - toMinor(run.nhf) - toMinor(run.paye) === toMinor(run.net), "pay run reconciles: gross − deductions = net");
  await payNetSalaries(A, runId, bank.id, today);

  // Bank reconciliation
  await importStatement(A, bank.id, `date,description,reference,amount\n${today},Payment ${tag},REF,-615000\n${today},Bank charges ${tag},CHG,-2500`);
  check((await autoReconcile(A, bank.id)) >= 1, "statement payment auto-matches its ledger entry");
  const charge = await db.bankStatementLine.findFirstOrThrow({ where: { tenantId: t.id, description: `Bank charges ${tag}` } });
  await postStatementLine(A, charge.id, acc["6200"]);
  check(!!(await db.bankStatementLine.findUniqueOrThrow({ where: { id: charge.id } })).matchedJournalLineId, "bank charge posted and matched");
  check((await reconciliation(t.id, bank.id)) !== null, "reconciliation view builds");
  check((await cashForecast(t.id)).weeks.length === 13, "13-week cash forecast builds");

  // Integration API
  const key = await createApiKey(A, `Power Billing ${tag}`);
  const k = (await authenticateKey(`Bearer ${key}`))!;
  check(!!k && k.tenantId === t.id, "API key authenticates to its company");
  check((await authenticateKey("Bearer efm_wrong")) === null, "a wrong key is refused");
  await savePostingRule(A, { eventCode: "power_billing.invoice", description: "Energy invoice", debitAccountCode: "1100", creditAccountCode: "4000", active: true });
  const ev = { externalRef: `PB-${tag}`, sourceSystem: "power-billing", eventCode: "power_billing.invoice", date: today, amount: "125000.50", description: "Energy", departmentCode: ops.code };
  const r1 = await postFromApi(k, "event", ev);
  check(r1.status === 201 && r1.body.status === "POSTED", "event posts through its transaction rule", r1);
  const r2 = await postFromApi(k, "event", ev);
  check(r2.status === 200 && r2.body.replay === true && r2.body.journalId === r1.body.journalId, "repeat externalRef is an idempotent replay", r2);
  const r3 = await postFromApi(k, "journal", { externalRef: `J-${tag}`, sourceSystem: "procurement", date: today, description: "Unbalanced", lines: [{ accountCode: "1200", debit: "10" }, { accountCode: "2000", credit: "9" }] });
  check(r3.status === 422, "unbalanced API journal is rejected", r3);
  const r4 = await postFromApi(k, "journal", { externalRef: `J-${tag}`, sourceSystem: "procurement", date: today, description: "GRN", lines: [{ accountCode: "1200", debit: "10" }, { accountCode: "2000", credit: "10" }] });
  check(r4.status === 201, "corrected journal with the same externalRef posts after a rejection", r4);
  const r5 = await postFromApi(k, "event", { ...ev, externalRef: `PB2-${tag}`, eventCode: "unknown.event" });
  check(r5.status === 422, "unknown event code is rejected", r5);
  const r6 = await documentFromApi(k, { externalRef: `DOC-${tag}`, sourceSystem: "power-billing", kind: "INVOICE", partyCode: customer.code, date: today, description: "Feb energy", lines: [{ accountCode: "4000", description: "Energy", quantity: 12, unitPrice: "85000", vatPercent: 7.5 }] });
  check(r6.status === 201 && r6.body.status === "DRAFT", "API creates a draft invoice", r6);

  // Import
  const imp = await runImport(A, "customers", `code,name,email,payment_terms_days\nI${tag},Imported Customer,x@example.com,45`);
  check(/1 customers created/.test(imp), "customer CSV import", imp);
  await expectError("bad CSV row is rejected with its row number", () => runImport(A, "employees", "staff_no,name,basic\nX1,No Pay,0"), /Row 2/);
  const ob = await runImport(A, "opening", "account_code,debit,credit\n1010,1000,\n3000,,900", { date: today });
  check(/Opening Balance Equity/.test(ob), "opening balances import balances the difference to 3900", ob);

  // The ledger still balances
  const tb = trialBalance(await loadAccounts(t.id), await netBalances(t.id));
  check(tb.balanced, "trial balance balances after all module postings", { dr: tb.totalDebit, cr: tb.totalCredit });

  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL ENTERPRISE CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
