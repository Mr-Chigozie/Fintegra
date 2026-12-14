/**
 * End-to-end check of the V3 features (statements of account, tax schedules
 * and remittances, payroll items and loans, payslips, investments and
 * borrowings, FX revaluation, report layouts and exports, webhooks, group
 * consolidation) against a live TEST database with the demo company.
 * Run after scripts/e2e-enterprise.ts. NEVER run against production.
 *
 *   npm run e2e:v3   (on a TEST database only)
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { db } from "../src/lib/db";
import { toMinor } from "../src/lib/accounting/money";
import { isoDate, loadAccounts, netBalances, postJournal, postSourceJournal, rejectJournal, saveDraft, submitForApproval, type Actor } from "../src/lib/services/ledger";
import { trialBalance } from "../src/lib/accounting/statements";
import { approveDocument, createSettlement, rejectDocument, saveDocument, submitDocument } from "../src/lib/services/subledger";
import { deliverNotifications } from "../src/lib/services/notifications";
import { createBankAccount } from "../src/lib/services/treasury";
import { addAdjustment, loadPayslips, payslipTable, preparePayRun, saveEmployee, saveEmployeeItem, savePayGroup, submitPayRun } from "../src/lib/services/payroll";
import { statementOfAccount, statementOfAccountTable } from "../src/lib/services/statements";
import { amountDue, createRemittance, scheduleTable, vatSchedule } from "../src/lib/services/tax";
import { accrueInterest, createFacility, facilityRegister, postRevaluation, saveRate, setAccountCurrency, settleFacility } from "../src/lib/services/registers";
import { createWebhook, deliverPending, verifySignature } from "../src/lib/services/webhooks";
import { addGroupAdjustment, consolidate, createGroup, decideMembership, inviteMember } from "../src/lib/services/consolidation";
import { provisionTenant } from "../src/lib/services/onboarding";
import { STATEMENT_TEMPLATES, TABLE_TEMPLATES } from "../src/lib/reporting/templates";
import { runStatementLayout } from "../src/lib/reporting/run";
import { runTable } from "../src/lib/reporting/datasets";
import { consolidatedTable } from "../src/lib/reporting/consolidated";
import { toXlsx } from "../src/lib/reporting/xlsx";
import { toPdf } from "../src/lib/reporting/pdf";
import { toCsv } from "../src/lib/reporting/table";

let failures = 0;
const j = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const check = (ok: boolean, label: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` → ${j(detail)}` : ""}`);
};
async function expectError(label: string, fn: () => Promise<unknown>, re: RegExp) {
  try { await fn(); check(false, label, "no error thrown"); } catch (e) { check(re.test((e as Error).message), label, (e as Error).message); }
}
const addDays = (d: string, n: number) => isoDate(new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000));

async function main() {
  const tag = Date.now().toString(36).toUpperCase().slice(-5);
  const t = await db.tenant.findUniqueOrThrow({ where: { slug: "demo" } });
  const admin = await db.user.findFirstOrThrow({ where: { tenantId: t.id }, include: { role: true } });
  const A: Actor = { tenantId: t.id, userId: admin.id, userName: admin.name };
  const acc = Object.fromEntries((await db.account.findMany({ where: { tenantId: t.id } })).map((a) => [a.code, a.id]));
  const today = isoDate(new Date());
  const monthStart = `${today.slice(0, 8)}01`;
  const from = new Date(`${monthStart}T00:00:00Z`), to = new Date(`${today}T00:00:00Z`);
  await db.approvalRule.updateMany({ where: { tenantId: t.id }, data: { active: false } });
  const bank = await db.bankAccount.findFirst({ where: { tenantId: t.id, accountId: acc["1020"] } }) ?? await createBankAccount(A, { name: "Main account", accountId: acc["1020"] });

  // ── Webhooks: a local receiver checks the signature ──
  const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
  const server = createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { received.push({ headers: req.headers, body: b }); res.writeHead(200).end("ok"); }); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const secret = await createWebhook(A, { name: `Receiver ${tag}`, url: `http://127.0.0.1:${port}/hook`, events: ["document.posted", "settlement.posted"] });
  check(secret.startsWith("whsec_"), "webhook endpoint created with a signing secret");

  // ── Revenue for the statement of account and VAT ──
  const customer = await db.party.create({ data: { tenantId: t.id, kind: "CUSTOMER", code: `V${tag}`, name: "Statement Customer Ltd", email: "ar@example.com" } });
  const inv = await saveDocument(A, "INVOICE", { partyId: customer.id, date: today, description: "Energy", lines: [{ accountId: acc["4000"], description: "Energy", quantity: "1", unitPrice: "1000000", taxRateBp: 750 }] });
  await submitDocument(A, inv);
  await createSettlement(A, { kind: "RECEIPT", partyId: customer.id, bankAccountId: bank.id, date: today, wht: "0", allocations: [{ documentId: inv, amount: "400000" }] });
  const soa = (await statementOfAccount(t.id, customer.id, from, to))!;
  check(soa.closing === toMinor("675000"), "statement of account: 1,075,000 invoiced less 400,000 received = 675,000", soa.closing);
  check(soa.ageing.reduce((s, x) => s + x, 0n) === soa.closing, "statement ageing totals the closing balance");
  const soaT = statementOfAccountTable(soa, from, to, t.baseCurrency);
  check(soaT.rows.length >= 3, "statement of account renders as a report table");

  const r = await deliverPending({ tenantId: t.id });
  check(r.sent >= 2 && received.length >= 2, "document.posted and settlement.posted delivered", { r, n: received.length });
  const sig = String(received[0]?.headers["x-efm-signature"] ?? "");
  check(verifySignature(secret, received[0]?.body ?? "", sig), "receiver verifies the HMAC signature");
  check(!verifySignature(secret, (received[0]?.body ?? "") + " ", sig), "a tampered body fails verification");
  server.close();

  // ── Tax ──
  const vat = await vatSchedule(t.id, from, to);
  check(vat.payable === vat.ledger.output - vat.ledger.input, "VAT schedule agrees with the VAT control accounts", { payable: vat.payable, ledger: vat.ledger });
  for (const k of ["vat", "wht", "paye", "pension", "nhf"] as const) {
    const tbl = await scheduleTable(t, k, from, to);
    check(!(tbl.notes ?? []).some((n) => /do not agree|DIFFERENCE/i.test(n)), `${k.toUpperCase()} schedule reconciles to the ledger`, tbl.notes);
  }
  const due = await amountDue(t.id, "VAT", from, to);
  const prior = await db.taxRemittance.findFirst({ where: { tenantId: t.id, kind: "VAT", periodTo: { gte: from } } });
  if (prior) {
    await expectError("overlapping VAT remittance is refused (rerun)", () => createRemittance(A, { kind: "VAT", from: monthStart, to: today, date: today, bankAccountId: bank.id }), /already|overlap|Nothing|No VAT/i);
  } else if (due.amount > 0n) {
    const rem = await createRemittance(A, { kind: "VAT", from: monthStart, to: today, date: today, bankAccountId: bank.id, reference: `FIRS-${tag}` });
    check(/posted/i.test(rem.message), "VAT remittance posts (no TAX approval rule)", rem.message);
    await expectError("overlapping VAT remittance is refused", () => createRemittance(A, { kind: "VAT", from: monthStart, to: today, date: today, bankAccountId: bank.id }), /already|overlap/i);
  } else check(true, "no VAT payable this month (skipped remittance)");

  // ── Payroll: pay group, loan, one-off arrears, payslips ──
  await savePayGroup(A, `G${tag}`, "Management");
  const group = await db.payGroup.findFirstOrThrow({ where: { tenantId: t.id, code: `G${tag}` } });
  const dept = await db.department.findFirst({ where: { tenantId: t.id } });
  await saveEmployee(A, { staffNo: `L${tag}`, name: "Loan Holder", departmentId: dept?.id, basic: "500000", housing: "200000", transport: "50000", otherAllowances: "0", annualRent: "0", nhfMember: false, payGroupId: group.id, email: "staff@example.com" } as never);
  const emp = await db.employee.findFirstOrThrow({ where: { tenantId: t.id, staffNo: `L${tag}` } });
  const n = await db.payRun.count({ where: { tenantId: t.id } });
  const period = `${2100 + Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  await saveEmployeeItem(A, { employeeId: emp.id, kind: "LOAN", description: "Car loan", amount: "100000", principal: "250000", taxable: false, pensionable: false, startPeriod: period, disburseFromBankId: bank.id, disburseDate: today });
  await saveEmployeeItem(A, { employeeId: emp.id, kind: "DEDUCTION", description: "Union dues", amount: "5000", taxable: false, pensionable: false, startPeriod: period });
  const runId = await preparePayRun(A, period, today, group.id);
  await addAdjustment(A, runId, { employeeId: emp.id, kind: "ARREARS", description: "Arrears", amount: "60000", taxable: true, pensionable: false });
  const run0 = await db.payRun.findUniqueOrThrow({ where: { id: runId }, include: { payslips: true } });
  check(run0.payslips.length === 1, "pay run includes only the pay group's employees", run0.payslips.length);
  check(toMinor(run0.otherDeductions) === toMinor("105000"), "loan repayment and union dues are other deductions", run0.otherDeductions.toString());
  check(toMinor(run0.gross) === toMinor("810000"), "gross includes the 60,000 arrears", run0.gross.toString());
  await submitPayRun(A, runId);
  const loan = await db.employeeDeduction.findFirstOrThrow({ where: { employeeId: emp.id, kind: "LOAN" } });
  check(toMinor(loan.balance) === toMinor("150000"), "loan balance reduced from 250,000 to 150,000", loan.balance.toString());
  const slips = await loadPayslips(t.id, runId);
  const pdf = await toPdf(slips.map((s) => payslipTable(s, t.baseCurrency)), { company: t.name });
  check(pdf.length > 1000 && Buffer.from(pdf.slice(0, 5)).toString() === "%PDF-", "payslip PDF generated", pdf.length);
  const run1 = await db.payRun.findUniqueOrThrow({ where: { id: runId } });
  check(toMinor(run1.gross) - toMinor(run1.pensionEmployee) - toMinor(run1.nhf) - toMinor(run1.paye) - toMinor(run1.otherDeductions) === toMinor(run1.net), "pay run reconciles with other deductions");

  // ── Investments and borrowings ──
  const start = addDays(today, -20);
  const startInPeriod = await db.accountingPeriod.findFirst({ where: { tenantId: t.id, status: "OPEN", startDate: { lte: new Date(`${start}T00:00:00Z`) }, endDate: { gte: new Date(`${start}T00:00:00Z`) } } });
  const s = startInPeriod ? start : today;
  const fid = await createFacility(A, { kind: "INVESTMENT", reference: `FD-${tag}`, counterparty: "Bank Plc", instrument: "Fixed deposit", principal: "10000000", ratePercent: "12", dayBasis: "365", startDate: s, maturityDate: addDays(s, 90), bankAccountId: bank.id, principalAccountId: acc["1300"], accruedAccountId: acc["1130"] });
  if (s !== today) {
    const msg = await accrueInterest(A, fid, today);
    check(msg.includes("65753.42") || msg.includes("65,753.42"), "20 days at 12% on 10,000,000 accrues 65,753.42", msg);
  }
  const reg = await facilityRegister(t.id, to);
  check(reg.rows.some((x) => x.f.id === fid) && reg.investments.reduce((a, b) => a + b, 0n) >= toMinor("10000000"), "facility in the register and maturity profile");
  const settle = await settleFacility(A, fid, { date: today, principal: "10000000" });
  check(/Maturity/.test(settle), "full redemption closes the investment", settle);
  check((await db.facility.findUniqueOrThrow({ where: { id: fid } })).status === "CLOSED", "facility status is CLOSED");
  await expectError("cannot redeem more than outstanding", () => settleFacility(A, fid, { date: today, principal: "1" }), /outstanding|not active|closed|Nothing/i);

  // ── FX revaluation: USD account 1030 holding 1,000 USD booked at 1,500 ──
  await setAccountCurrency(A, acc["1030"], "USD");
  await db.$transaction((tx) => postSourceJournal(tx, A, { date: to, description: `USD deposit ${tag}`, source: "TREASURY", externalRef: `usd:${tag}`, lines: [{ accountId: acc["1030"], debit: toMinor("1500000"), credit: 0n }, { accountId: acc["3000"], debit: 0n, credit: toMinor("1500000") }] }));
  await saveRate(A, { currency: "USD", date: today, rate: "1600" });
  const before = (await netBalances(t.id)).get(acc["1030"]) ?? 0n;
  const usd = (Number(before) / 100 / 1500).toFixed(2);
  const fxMsg = await postRevaluation(A, today, [{ accountId: acc["1030"], foreign: usd }]);
  const after = (await netBalances(t.id)).get(acc["1030"]) ?? 0n;
  check(after === toMinor(usd) * 1600n, "USD account restated at the closing rate", { before, after, usd, fxMsg });

  // ── Report layouts and exports ──
  for (const tpl of STATEMENT_TEMPLATES) {
    const r2 = await runStatementLayout(t, tpl.definition, { from: new Date(`${today.slice(0, 4)}-01-01T00:00:00Z`), to }, tpl.name);
    check(r2.table.rows.length > 3, `layout ${tpl.code} runs (${r2.missing.length} uncovered, ${r2.doubled.length} doubled)`);
    if (tpl.code === "SOFP") check(r2.missing.length === 0, "SOFP template covers every balance-sheet account with a balance", r2.missing.map((a) => a.code));
    const x = toXlsx(r2.table, { company: t.name });
    check(x.subarray(0, 2).toString() === "PK", `layout ${tpl.code} exports to xlsx`);
  }
  for (const tpl of TABLE_TEMPLATES) {
    const tb = await runTable(t.id, tpl.dataset, tpl.definition, from, to, tpl.name, []);
    check(tb.columns.length > 0, `table layout ${tpl.code} runs (${tb.rows.length} rows)`);
    check(toCsv(tb, { company: t.name }).length > 0, `table layout ${tpl.code} exports to CSV`);
  }

  // ── Consolidation: a 60%-owned subsidiary in USD ──
  const plan = await db.plan.findFirstOrThrow({ where: { code: "enterprise" } });
  const sub = await provisionTenant({ companyName: `Subsidiary ${tag}`, slug: `sub-${tag.toLowerCase()}`, businessType: "Energy", reportingFramework: t.reportingFramework, baseCurrency: "USD", fyStartMonth: t.fyStartMonth, planId: plan.id, billingCycle: "MONTHLY" as never, adminName: "Sub Admin", adminEmail: `sub-${tag}@example.com`, adminPasswordHash: "x", startActive: true, graceDays: 7 });
  const SA: Actor = { tenantId: sub.tenant.id, userId: sub.admin.id, userName: sub.admin.name };
  const sacc = Object.fromEntries((await db.account.findMany({ where: { tenantId: sub.tenant.id } })).map((a) => [a.code, a.id]));
  await db.$transaction((tx) => postSourceJournal(tx, SA, { date: to, description: "Capital and sales", source: "TREASURY", externalRef: `sub:${tag}`, lines: [
    { accountId: sacc["1020"], debit: toMinor("1000"), credit: 0n }, { accountId: sacc["3000"], debit: 0n, credit: toMinor("600") }, { accountId: sacc["4000"], debit: 0n, credit: toMinor("400") },
  ] }));
  const gid = await createGroup(A, { name: `Group ${tag}`, currency: t.baseCurrency, eliminationCodes: "" });
  await inviteMember(A, gid, sub.tenant.slug, "60");
  let c = await consolidate(t.id, gid, from, to);
  check(c.members.length === 1, "an invited subsidiary is not consolidated before it accepts");
  const mem = await db.consolidationMember.findFirstOrThrow({ where: { groupId: gid } });
  await expectError("the parent cannot accept on the subsidiary's behalf", () => decideMembership(A, mem.id, "ACCEPT"), /not found/i);
  await decideMembership(SA, mem.id, "ACCEPT");
  c = await consolidate(t.id, gid, from, to);
  check(c.members.length === 2, "subsidiary included after accepting");
  const total = [...c.closing.values()].reduce((a, b) => a + b, 0n);
  check(total === 0n, "consolidated balances net to zero", total);
  check(c.nciEquity > 0n, "non-controlling interest recognised for the 40% outside share", c.nciEquity);
  await addGroupAdjustment(A, gid, { date: today, description: "Test top-side", lines: "6290,100,0\n2010,0,100" });
  for (const k of ["tb", "is", "fp"] as const) {
    const ct = await consolidatedTable(t.id, gid, k, { from, to, fromStr: monthStart, toStr: today });
    check(ct.rows.length > 2, `consolidated ${k} report builds`);
    if (k === "fp") check(!(ct.notes ?? []).some((x) => /do not agree|DIFFERENCE/.test(x)), "consolidated position balances", ct.notes);
  }

  // ── Approval alerts ──
  await db.budget.updateMany({ where: { tenantId: t.id, control: "BLOCK" }, data: { control: "WARN" } });
  const approverRole = await db.role.findFirstOrThrow({ where: { tenantId: t.id, name: "Approver" } });
  const apUser = await db.user.create({ data: { tenantId: t.id, email: `alerts-${tag}@demo.test`, name: "Alert Approver", passwordHash: "x", roleId: approverRole.id } });
  const AP = { tenantId: t.id, userId: apUser.id, userName: apUser.name, roleId: approverRole.id };
  const inbox = (userId: string, kind: string, entityId: string) => db.notification.findFirst({ where: { userId, kind, entityId } });
  await db.approvalRule.create({ data: { tenantId: t.id, docType: "BILL", level: 1, minAmount: "0", roleId: approverRole.id } });
  const supp = await db.party.create({ data: { tenantId: t.id, kind: "SUPPLIER", code: `N${tag}`, name: "Alert Supplier Ltd" } });
  const billA = await saveDocument(A, "BILL", { partyId: supp.id, date: today, description: "Alert test A", lines: [{ accountId: acc["6290"], description: "x", quantity: "1", unitPrice: "1000", taxRateBp: 0 }] });
  await submitDocument(A, billA);
  const req = await inbox(apUser.id, "APPROVAL_REQUEST", billA);
  check(!!req && !req.readAt && req.href === `/app/expenditure/documents/${billA}`, "submitting a bill alerts the approving role", req);
  check(!(await inbox(admin.id, "APPROVAL_REQUEST", billA)), "the preparer is not asked to approve their own bill");
  await approveDocument(AP, billA);
  check(!!(await db.notification.findFirst({ where: { id: req!.id, readAt: { not: null } } })), "the open request is marked read once acted on");
  check(!!(await inbox(admin.id, "APPROVED", billA)), "the preparer is told the bill was approved");
  const billB = await saveDocument(A, "BILL", { partyId: supp.id, date: today, description: "Alert test B", lines: [{ accountId: acc["6290"], description: "x", quantity: "1", unitPrice: "2000", taxRateBp: 0 }] });
  await submitDocument(A, billB);
  await rejectDocument(AP, billB, "Wrong cost centre");
  const rej = await inbox(admin.id, "REJECTED", billB);
  check(!!rej && /Wrong cost centre/.test(rej.body ?? ""), "the preparer is told the bill was returned, with the reason", rej);
  await db.tenant.update({ where: { id: t.id }, data: { requireApproval: true } });
  const jl = (d: string, c: string) => [{ accountId: acc["6290"], debit: d, credit: "0" }, { accountId: acc["1020"], debit: "0", credit: c }];
  const jid = await saveDraft(A, { date: today, description: `Alert journal ${tag}`, source: "MANUAL", lines: jl("500", "500") } as never);
  await submitForApproval(A, jid);
  check(!!(await inbox(apUser.id, "APPROVAL_REQUEST", jid)), "journal submitted for approval alerts journal approvers");
  await rejectJournal(AP, jid, "Attach support");
  check(!!(await inbox(admin.id, "REJECTED", jid)), "journal preparer told it was returned");
  await submitForApproval(A, jid);
  await postJournal(AP, jid, { approve: true });
  check(!!(await inbox(admin.id, "APPROVED", jid)), "journal preparer told it was approved and posted");
  await db.tenant.update({ where: { id: t.id }, data: { requireApproval: false } });
  await db.approvalRule.updateMany({ where: { tenantId: t.id }, data: { active: false } });
  const del = await deliverNotifications({ limit: 500 });
  check(del.sent + del.skipped + del.failed > 0 && (await db.notification.count({ where: { tenantId: t.id, emailStatus: "PENDING" } })) === 0, "alert emails processed (skipped when SMTP is not configured)", del);

  // ── Department approval chains and named approvers ──
  await db.budget.updateMany({ where: { tenantId: t.id, control: "BLOCK" }, data: { control: "WARN" } });
  const opsD = await db.department.create({ data: { tenantId: t.id, code: `OP${tag}`, name: "Operations" } });
  const plantD = await db.department.create({ data: { tenantId: t.id, code: `PL${tag}`, name: "Plant", parentId: opsD.id } });
  const finD = await db.department.create({ data: { tenantId: t.id, code: `FN${tag}`, name: "Finance" } });
  const apRole = await db.role.findFirstOrThrow({ where: { tenantId: t.id, name: "Approver" } });
  const opsRole = await db.role.create({ data: { tenantId: t.id, name: `Ops Manager ${tag}`, permissions: ["documents.approve", "reports.view"] } });
  const mk = (name: string, roleId: string) => db.user.create({ data: { tenantId: t.id, email: `${name.toLowerCase()}-${tag}@demo.test`, name: `${name} ${tag}`, passwordHash: "x", roleId } });
  const opsMgr = await mk("OpsMgr", opsRole.id), cfo1 = await mk("CfoOne", apRole.id), cfo2 = await mk("CfoTwo", apRole.id);
  const as = (u: { id: string; name: string; roleId: string }) => ({ tenantId: t.id, userId: u.id, userName: u.name, roleId: u.roleId });
  await db.approvalRule.updateMany({ where: { tenantId: t.id }, data: { active: false } });
  await db.approvalRule.create({ data: { tenantId: t.id, docType: "BILL", level: 1, minAmount: "0", roleId: apRole.id } });
  await db.approvalRule.create({ data: { tenantId: t.id, docType: "BILL", level: 1, minAmount: "0", roleId: opsRole.id, departmentId: opsD.id } });
  await db.approvalRule.create({ data: { tenantId: t.id, docType: "BILL", level: 2, minAmount: "0", roleId: apRole.id, departmentId: opsD.id, approverUserId: cfo1.id } });
  const sup2 = await db.party.create({ data: { tenantId: t.id, kind: "SUPPLIER", code: `D${tag}`, name: "Dept Chain Supplier" } });
  const billFor = async (deptId: string, amt: string) => {
    const id = await saveDocument(A, "BILL", { partyId: sup2.id, date: today, description: "Dept chain", lines: [{ accountId: acc["6290"], departmentId: deptId, description: "x", quantity: "1", unitPrice: amt, taxRateBp: 0 }] });
    await submitDocument(A, id); return id;
  };
  const pb = await billFor(plantD.id, "3000");
  check(!!(await inbox(opsMgr.id, "APPROVAL_REQUEST", pb)) && !(await inbox(cfo1.id, "APPROVAL_REQUEST", pb)), "sub-department bill goes to the parent department's level 1 (Ops Manager) only");
  await expectError("a company-chain approver cannot act on a department-chain level", () => approveDocument(as(cfo2), pb), /different role/);
  await approveDocument(as(opsMgr), pb);
  check(!!(await inbox(cfo1.id, "APPROVAL_REQUEST", pb)) && !(await inbox(cfo2.id, "APPROVAL_REQUEST", pb)), "level 2 alert goes to the named approver only");
  await expectError("another user with the same role cannot approve a named level", () => approveDocument(as(cfo2), pb), /named approver/);
  check((await approveDocument(as(cfo1), pb)).includes("posted"), "named approver approves and the bill posts");
  const fb = await billFor(finD.id, "2000");
  check(!!(await inbox(cfo2.id, "APPROVAL_REQUEST", fb)) && !(await inbox(opsMgr.id, "APPROVAL_REQUEST", fb)), "a department without its own chain uses the company-wide chain");
  check((await approveDocument(as(cfo2), fb)).includes("posted"), "company-wide single level posts the bill");
  await db.approvalRule.updateMany({ where: { tenantId: t.id }, data: { active: false } });

  // ── CSV imports: invoices, bills, opening open items, journals ──
  const { runImport } = await import("../src/lib/services/import");
  const custC = `IC${tag}`, supC = `IS${tag}`;
  await runImport(A, "customers", `code,name,payment_terms_days\n${custC},Import Customer,30`);
  await runImport(A, "suppliers", `code,name,payment_terms_days\n${supC},Import Supplier,30`);
  const invCsv = `document_ref,customer_code,date,due_date,description,account_code,line_description,quantity,unit_price,vat_percent,department_code
X${tag}-1,${custC},${today},,Energy,4000,Energy,10,1000,7.5,
X${tag}-1,${custC},${today},,Energy,4010,Capacity,1,500,7.5,
X${tag}-2,${custC},${today},,Service,4010,Service,1,2000,,`;
  const i1 = await runImport(A, "invoices", invCsv);
  const impDocs = await db.partyDocument.findMany({ where: { tenantId: t.id, externalRef: { startsWith: `import:INVOICE:X${tag}` } }, include: { lines: true } });
  check(/2 draft invoice/.test(i1) && impDocs.length === 2 && impDocs.every((d) => d.status === "DRAFT"), "invoice CSV creates one draft per document_ref", i1);
  const twoLine = impDocs.find((d) => d.reference === `X${tag}-1`)!;
  check(twoLine.lines.length === 2 && toMinor(twoLine.total) === toMinor("11287.50"), "multi-line invoice totals with VAT (10,500 + 7.5%)", twoLine.total.toString());
  check(/2 already imported/.test(await runImport(A, "invoices", invCsv)), "re-running the same invoice file skips what was imported");
  const docsBefore = await db.partyDocument.count({ where: { tenantId: t.id } });
  await expectError("one bad row rejects the whole invoice file", () => runImport(A, "invoices", invCsv.replace(/X(\w+)-/g, "Y$1-").replace(",4010,Service,", ",9999,Service,")), /Row 4: unknown account 9999/);
  check(await db.partyDocument.count({ where: { tenantId: t.id } }) === docsBefore, "nothing is created when a file is rejected");
  const billCsv = `document_ref,supplier_code,date,due_date,description,account_code,line_description,quantity,unit_price,vat_percent,department_code\nB${tag}-1,${supC},${today},,Fuel,6110,Diesel,100,1150,7.5,`;
  check(/1 draft bill/.test(await runImport(A, "bills", billCsv)), "bill CSV creates a draft bill");

  const recvBefore = (await netBalances(t.id)).get(acc["1100"]) ?? 0n;
  const openCsv = `type,document_ref,party_code,date,due_date,amount_outstanding,description,department_code
INVOICE,OI${tag}-1,${custC},2025-10-31,2025-11-30,48500,October energy,
BILL,OB${tag}-1,${supC},2025-11-15,2025-12-15,12750,Fuel,`;
  const oi = await runImport(A, "open_items", openCsv, { date: today });
  check(/2 open item\(s\) posted/.test(oi), "opening open items are posted", oi);
  const recvAfter = (await netBalances(t.id)).get(acc["1100"]) ?? 0n;
  check(recvAfter - recvBefore === toMinor("48500"), "receivables rise by the open invoice amount", { recvBefore, recvAfter });
  const custP = await db.party.findFirstOrThrow({ where: { tenantId: t.id, code: custC } });
  const soaO = (await statementOfAccount(t.id, custP.id, new Date("2000-01-01T00:00:00Z"), to))!;
  check(soaO.open.some((o) => o.doc.reference === `OI${tag}-1` && o.outstanding === toMinor("48500")), "the open invoice shows on the customer's statement as unpaid", soaO.open.map((o) => o.doc.reference));
  const oiDoc = await db.partyDocument.findFirstOrThrow({ where: { tenantId: t.id, externalRef: `import:open:INVOICE:OI${tag}-1` } });
  check(isoDate(oiDoc.dueDate) === "2025-11-30", "the original due date is kept for ageing");
  check(/2 already imported/.test(await runImport(A, "open_items", openCsv, { date: today })), "re-running open items skips them");

  const jCsv = `journal_ref,date,description,reference,account_code,debit,credit,line_description,department_code,branch_code
J${tag}-1,${today},Accrual,ACR,6170,1500,,Audit fee,,
J${tag}-1,${today},Accrual,ACR,2100,,1500,Audit fee,,
J${tag}-2,${today},Reclass,RC,6290,200,,Reclass,,
J${tag}-2,${today},Reclass,RC,6200,,200,Reclass,,`;
  await db.tenant.update({ where: { id: t.id }, data: { requireApproval: false } });
  const jr = await runImport(A, "journals", jCsv, { mode: "post", canPost: true });
  const impJ = await db.journalEntry.findMany({ where: { tenantId: t.id, externalRef: { startsWith: `import:journal:J${tag}` } } });
  check(/2 posted/.test(jr) && impJ.length === 2 && impJ.every((j) => j.status === "POSTED"), "journal CSV posts balanced journals", jr);
  await expectError("an unbalanced journal rejects the file", () => runImport(A, "journals", jCsv.replace(/J(\w+)-/g, "K$1-").replace(",,200,Reclass", ",,150,Reclass"), { mode: "post", canPost: true }), /does not balance/);
  const dr = await runImport(A, "journals", jCsv.replace(/J(\w+)-/g, "D$1-"), { mode: "draft" });
  check(/2 draft journal/.test(dr), "journal CSV can create drafts for review", dr);
  await expectError("posting needs the journal.post permission", () => runImport(A, "journals", jCsv.replace(/J(\w+)-/g, "P$1-"), { mode: "post", canPost: false }), /permission to post/);

  // ── Ledger format: balances b/f and c/f, running balance, filters, two-level grouping ──
  const { generalLedgerTable } = await import("../src/lib/reporting/build");
  const yStart = new Date(`${today.slice(0, 4)}-01-01T00:00:00Z`);
  const glT = await generalLedgerTable(t, acc["1020"], { from: yStart, to, fromStr: isoDate(yStart), toStr: today });
  const bal = glT.columns.length - 1;
  const bf = glT.rows.find((r) => String(r.cells[0]).startsWith("Balance brought forward"))!;
  const cf = glT.rows.find((r) => String(r.cells[0]).startsWith("Balance carried forward"))!;
  const lineRows = glT.rows.filter((r) => r.indent === 1);
  const netTo = (await netBalances(t.id, { to })).get(acc["1020"]) ?? 0n;
  check(glT.columns[bal].label === "Balance" && cf.cells[bal] === netTo, "GL c/f balance equals the ledger balance at the end date", { cf: cf.cells[bal], netTo });
  const mov = lineRows.reduce((x, r) => x + ((r.cells[4] as bigint) ?? 0n) - ((r.cells[5] as bigint) ?? 0n), 0n);
  check((bf.cells[bal] as bigint) + mov === cf.cells[bal], "b/f + period movement = c/f");
  check(lineRows.length > 0 && lineRows[lineRows.length - 1].cells[bal] === cf.cells[bal], "last running balance equals c/f");
  const allT = await generalLedgerTable(t, "all", { from: yStart, to, fromStr: isoDate(yStart), toStr: today });
  const cfs = allT.rows.filter((r) => String(r.cells[0]).startsWith("Balance carried forward")).length;
  check(cfs > 5, "all-accounts ledger lists every account with a balance or movement", cfs);
  const payOnly = await runTable(t.id, "gl_lines", { columns: [{ field: "date" }, { field: "source" }, { field: "debit" }, { field: "credit" }], filters: { source: "PAYROLL" } }, yStart, to, "x", []);
  check(payOnly.rows.length > 0 && payOnly.rows.every((r) => r.cells[1] === "PAYROLL"), "source filter keeps payroll lines only", payOnly.rows.length);
  const two = await runTable(t.id, "gl_lines", { columns: [{ field: "description" }, { field: "debit" }, { field: "credit" }], groupBy: "source", groupBy2: "account", totals: true, filters: {} }, yStart, to, "x", []);
  const heads = two.rows.filter((r) => r.style === "heading");
  check(heads.some((r) => !r.indent) && heads.some((r) => r.indent === 1), "two-level grouping produces nested headings", heads.length);
  const grand = two.rows[two.rows.length - 1];
  const topSubs = two.rows.filter((r) => r.style === "subtotal" && !r.indent);
  check(topSubs.reduce((x, r) => x + (r.cells[1] as bigint), 0n) === grand.cells[1], "first-level subtotals add up to the grand total");
  await expectError("balances without account grouping are refused", () => runTable(t.id, "gl_lines", { columns: [{ field: "debit" }], groupBy: "source", balances: true, filters: {} }, yStart, to, "x", []), /grouped by account/);

  const tb = trialBalance(await loadAccounts(t.id), await netBalances(t.id));
  check(tb.balanced, "demo trial balance still balances", { dr: tb.totalDebit, cr: tb.totalCredit });
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL V3 CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
