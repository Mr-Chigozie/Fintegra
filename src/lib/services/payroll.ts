/**
 * Payroll: employees, pay groups, recurring items (allowances, deductions,
 * staff loans), one-off adjustments (arrears, bonuses), pay runs and
 * statutory deductions, posted to the ledger. Rates come from the payroll
 * policy (Configuration → Policies).
 */
import type { EmployeeItemKind } from "@prisma/client";
import { db, type Tx } from "../db";
import { formatMoney, toDecimalString, toMinor, type Minor } from "../accounting/money";
import { computePayFull, type PayItems } from "../finance/payroll";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { getPolicy, resolveAccounts } from "../policies";
import type { ReportTable, Row } from "../reporting/table";
import { parseDate, postSourceJournal, type Actor } from "./ledger";
import { recordApproval, recordRejection, startApproval, type Approver } from "./approvals";
import { emitEvent } from "./webhooks";

const TX = { timeout: 30_000 };
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface EmployeeInput {
  staffNo: string; name: string; email?: string; departmentId?: string; payGroupId?: string;
  basic: string; housing: string; transport: string; otherAllowances: string; annualRent: string;
  pensionPin?: string; pfaName?: string; taxId?: string; nhfMember: boolean; bankName?: string; bankAccountNo?: string; active?: boolean;
}

export async function saveEmployee(actor: Actor, input: EmployeeInput, id?: string) {
  if (!input.staffNo.trim() || !input.name.trim()) throw new UserError("Enter a staff number and name.");
  let money: Record<string, string>;
  try {
    money = Object.fromEntries((["basic", "housing", "transport", "otherAllowances", "annualRent"] as const).map((k) => {
      const v = toMinor(input[k] || "0");
      if (v < 0n) throw new Error(`${k} cannot be negative.`);
      return [k, toDecimalString(v)];
    }));
  } catch (e) { throw new UserError((e as Error).message); }
  if (toMinor(money.basic) <= 0n) throw new UserError("Enter the monthly basic salary.");
  if (input.departmentId && !(await db.department.findFirst({ where: { id: input.departmentId, tenantId: actor.tenantId } }))) throw new UserError("Invalid department.");
  if (input.payGroupId && !(await db.payGroup.findFirst({ where: { id: input.payGroupId, tenantId: actor.tenantId } }))) throw new UserError("Invalid pay group.");
  const data = {
    staffNo: input.staffNo.trim().toUpperCase(), name: input.name.trim(), email: input.email?.trim() || null, departmentId: input.departmentId || null, payGroupId: input.payGroupId || null,
    basic: money.basic, housing: money.housing, transport: money.transport, otherAllowances: money.otherAllowances, annualRent: money.annualRent,
    pensionPin: input.pensionPin?.trim() || null, pfaName: input.pfaName?.trim() || null, taxId: input.taxId?.trim() || null, nhfMember: input.nhfMember,
    bankName: input.bankName?.trim() || null, bankAccountNo: input.bankAccountNo?.trim() || null, active: input.active ?? true,
  };
  if (id) {
    const e = await db.employee.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!e) throw new UserError("Employee not found.");
    await db.employee.update({ where: { id }, data });
    await auditTenant({ ...actor, action: "employee.update", entityType: "Employee", entityId: id, details: { staffNo: data.staffNo } });
    return id;
  }
  const e = await db.employee.create({ data: { ...data, tenantId: actor.tenantId } });
  await auditTenant({ ...actor, action: "employee.create", entityType: "Employee", entityId: e.id, details: { staffNo: data.staffNo } });
  return e.id;
}

export async function savePayGroup(actor: Actor, code: string, name: string) {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,20}$/.test(c) || !name.trim()) throw new UserError("Enter a code (2–20 letters, digits or hyphens) and a name.");
  const g = await db.payGroup.upsert({ where: { tenantId_code: { tenantId: actor.tenantId, code: c } }, create: { tenantId: actor.tenantId, code: c, name: name.trim() }, update: { name: name.trim() } });
  await auditTenant({ ...actor, action: "pay_group.save", entityType: "PayGroup", entityId: g.id, details: { code: c } });
}

// ─────────────────────────── recurring items and loans ───────────────────────────

export interface ItemInput {
  employeeId: string; kind: EmployeeItemKind; description: string; amount: string; principal?: string;
  taxable: boolean; pensionable: boolean; accountId?: string; startPeriod: string; endPeriod?: string;
  /** Loans: pay the principal out of this bank account now */
  disburseFromBankId?: string; disburseDate?: string;
}

export async function saveEmployeeItem(actor: Actor, input: ItemInput): Promise<string> {
  if (!input.description.trim()) throw new UserError("Describe the item.");
  if (!PERIOD.test(input.startPeriod) || (input.endPeriod && !PERIOD.test(input.endPeriod))) throw new UserError("Periods must be YYYY-MM.");
  if (input.endPeriod && input.endPeriod < input.startPeriod) throw new UserError("The end period is before the start period.");
  let amount: Minor, principal = 0n;
  try {
    amount = toMinor(input.amount);
    if (input.kind === "LOAN") principal = toMinor(input.principal || "0");
  } catch (e) { throw new UserError((e as Error).message); }
  if (amount <= 0n) throw new UserError("Enter the monthly amount.");
  if (input.kind === "LOAN" && principal < amount) throw new UserError("Enter the loan principal (at least one instalment).");
  return db.$transaction(async (tx) => {
    const emp = await tx.employee.findFirst({ where: { id: input.employeeId, tenantId: actor.tenantId } });
    if (!emp) throw new UserError("Employee not found.");
    const fallback = input.kind === "LOAN" ? "staffLoans" : input.kind === "DEDUCTION" ? "otherDeductions" : "salaries";
    const accountId = input.accountId || (await resolveAccounts(tx, actor.tenantId, [fallback]))[fallback];
    const acct = await tx.account.findFirst({ where: { id: accountId, tenantId: actor.tenantId, isActive: true, isPostable: true } });
    if (!acct) throw new UserError("Select an active postable account.");
    if (input.kind === "LOAN" && acct.type !== "ASSET") throw new UserError("A staff loan must post to an asset (receivable) account.");
    if (input.kind === "EARNING" && acct.type !== "EXPENSE") throw new UserError("An earning must post to an expense account.");
    if (input.kind === "DEDUCTION" && acct.type !== "LIABILITY") throw new UserError("A deduction must post to a liability (payable) account.");
    const item = await tx.employeeDeduction.create({
      data: {
        tenantId: actor.tenantId, employeeId: emp.id, kind: input.kind, description: input.description.trim(), amount: toDecimalString(amount),
        principal: toDecimalString(principal), balance: toDecimalString(principal), taxable: input.kind === "EARNING" ? input.taxable : false,
        pensionable: input.kind === "EARNING" ? input.pensionable : false, accountId: acct.id, startPeriod: input.startPeriod, endPeriod: input.endPeriod || null,
      },
    });
    if (input.kind === "LOAN" && input.disburseFromBankId) {
      const bank = await tx.bankAccount.findFirst({ where: { id: input.disburseFromBankId, tenantId: actor.tenantId, active: true } });
      if (!bank) throw new UserError("Select the bank account to pay the loan from.");
      const j = await postSourceJournal(tx, actor, {
        date: parseDate(input.disburseDate || new Date().toISOString().slice(0, 10)), description: `Staff loan ${emp.staffNo} ${emp.name}: ${item.description}`,
        source: "PAYROLL", reference: `LOAN-${emp.staffNo}`, externalRef: `loan:${item.id}`,
        lines: [
          { accountId: acct.id, debit: principal, credit: 0n, departmentId: emp.departmentId, description: item.description },
          { accountId: bank.accountId, debit: 0n, credit: principal, description: `Loan to ${emp.name}` },
        ],
      });
      await tx.employeeDeduction.update({ where: { id: item.id }, data: { disbursementJournalId: j.id } });
    }
    await auditTenant({ ...actor, action: `employee_item.create`, entityType: "Employee", entityId: emp.id, details: { kind: input.kind, description: item.description, amount: toDecimalString(amount), principal: toDecimalString(principal) } }, tx);
    return item.id;
  }, TX);
}

export async function stopEmployeeItem(actor: Actor, id: string) {
  const it = await db.employeeDeduction.findFirst({ where: { id, tenantId: actor.tenantId } });
  if (!it) throw new UserError("Item not found.");
  await db.employeeDeduction.update({ where: { id }, data: { active: false } });
  await auditTenant({ ...actor, action: "employee_item.stop", entityType: "Employee", entityId: it.employeeId, details: { description: it.description } });
}

export async function addAdjustment(actor: Actor, runId: string, input: { employeeId: string; kind: string; description: string; amount: string; taxable: boolean; pensionable: boolean }) {
  if (!["ARREARS", "BONUS", "DEDUCTION"].includes(input.kind)) throw new UserError("Choose arrears, bonus or deduction.");
  if (!input.description.trim()) throw new UserError("Describe the adjustment.");
  let amount: Minor;
  try { amount = toMinor(input.amount); } catch (e) { throw new UserError((e as Error).message); }
  if (amount <= 0n) throw new UserError("Enter a positive amount.");
  const run = await db.payRun.findFirst({ where: { id: runId, tenantId: actor.tenantId } });
  if (!run || run.status !== "DRAFT") throw new UserError("Adjustments can only be added to a draft pay run.");
  const emp = await db.employee.findFirst({ where: { id: input.employeeId, tenantId: actor.tenantId } });
  if (!emp) throw new UserError("Employee not found.");
  await db.payRunAdjustment.create({
    data: { tenantId: actor.tenantId, payRunId: run.id, employeeId: emp.id, kind: input.kind, description: input.description.trim(), amount: toDecimalString(amount), taxable: input.kind !== "DEDUCTION" && input.taxable, pensionable: input.kind === "ARREARS" && input.pensionable },
  });
  await auditTenant({ ...actor, action: "payroll.adjustment.add", entityType: "PayRun", entityId: run.id, details: { employee: emp.staffNo, kind: input.kind, amount: toDecimalString(amount) } });
  await preparePayRun(actor, run.period, run.payDate.toISOString().slice(0, 10), run.payGroupId ?? undefined);
}

export async function removeAdjustment(actor: Actor, id: string) {
  const a = await db.payRunAdjustment.findFirst({ where: { id, tenantId: actor.tenantId }, include: { payRun: true } });
  if (!a || a.payRun.status !== "DRAFT") throw new UserError("Only adjustments on a draft pay run can be removed.");
  await db.payRunAdjustment.delete({ where: { id } });
  await preparePayRun(actor, a.payRun.period, a.payRun.payDate.toISOString().slice(0, 10), a.payRun.payGroupId ?? undefined);
}

// ─────────────────────────── pay runs ───────────────────────────

interface SlipDetail {
  basic: string; housing: string; transport: string; other: string;
  annualTaxable: string; annualTax: string; rentRelief: string; oneOffTax: string;
  earnings: { id: string; description: string; amount: string; accountId: string; taxable: boolean }[];
  oneOff: { id: string; kind: string; description: string; amount: string }[];
  deductions: { id: string; description: string; amount: string; accountId: string }[];
  loans: { id: string; description: string; amount: string; accountId: string; balanceAfter: string }[];
}

const activeIn = (period: string) => ({ active: true, startPeriod: { lte: period }, OR: [{ endPeriod: null }, { endPeriod: { gte: period } }] });

/** Create (or recalculate) the draft pay run for YYYY-MM and a pay group (none = employees without a group). */
export async function preparePayRun(actor: Actor, period: string, payDateStr: string, payGroupId?: string): Promise<string> {
  if (!PERIOD.test(period)) throw new UserError("Pay period must be YYYY-MM.");
  const payDate = parseDate(payDateStr);
  const policy = await getPolicy(actor.tenantId, "payroll");
  return db.$transaction(async (tx) => {
    if (payGroupId && !(await tx.payGroup.findFirst({ where: { id: payGroupId, tenantId: actor.tenantId } }))) throw new UserError("Invalid pay group.");
    const groupKey = payGroupId ?? "";
    let run = await tx.payRun.findFirst({ where: { tenantId: actor.tenantId, period, groupKey } });
    if (run && run.status !== "DRAFT") throw new UserError(`The ${period} pay run for this group is already ${run.status.toLowerCase().replace("_", " ")}.`);
    const employees = await tx.employee.findMany({
      where: { tenantId: actor.tenantId, active: true, payGroupId: payGroupId ?? null },
      include: { items: { where: activeIn(period) } }, orderBy: { staffNo: "asc" },
    });
    if (!employees.length) throw new UserError("There are no active employees in this pay group.");
    run = run
      ? await tx.payRun.update({ where: { id: run.id }, data: { payDate } })
      : await tx.payRun.create({ data: { tenantId: actor.tenantId, period, payDate, payGroupId: payGroupId ?? null, groupKey, createdById: actor.userId } });
    const adjustments = await tx.payRunAdjustment.findMany({ where: { payRunId: run.id, tenantId: actor.tenantId } });
    await tx.payslip.deleteMany({ where: { payRunId: run.id, tenantId: actor.tenantId } });
    const t = { gross: 0n, net: 0n, paye: 0n, pe: 0n, pr: 0n, nhf: 0n, other: 0n };
    const slips = employees.map((e) => {
      const earnings = e.items.filter((i) => i.kind === "EARNING");
      const deductions = e.items.filter((i) => i.kind === "DEDUCTION");
      const loans = e.items.filter((i) => i.kind === "LOAN" && toMinor(i.balance) > 0n).map((i) => {
        const bal = toMinor(i.balance), inst = toMinor(i.amount);
        return { item: i, amount: inst < bal ? inst : bal, balanceAfter: (inst < bal ? bal - inst : 0n) };
      });
      const adj = adjustments.filter((a) => a.employeeId === e.id);
      const oneOffEarn = adj.filter((a) => a.kind !== "DEDUCTION");
      const oneOffDed = adj.filter((a) => a.kind === "DEDUCTION");
      const items: PayItems = {
        earnings: earnings.map((i) => ({ amount: toMinor(i.amount), taxable: i.taxable, pensionable: i.pensionable })),
        oneOff: oneOffEarn.map((a) => ({ amount: toMinor(a.amount), taxable: a.taxable, pensionable: a.pensionable })),
        deductions: [...deductions.map((i) => toMinor(i.amount)), ...oneOffDed.map((a) => toMinor(a.amount))],
        loans: loans.map((l) => l.amount),
      };
      const p = computePayFull({ basic: toMinor(e.basic), housing: toMinor(e.housing), transport: toMinor(e.transport), other: toMinor(e.otherAllowances), annualRent: toMinor(e.annualRent), nhfMember: e.nhfMember }, items, policy);
      if (p.net < 0n) throw new UserError(`${e.staffNo} ${e.name}: deductions exceed pay by ${formatMoney(-p.net)}. Reduce a deduction or loan instalment.`);
      t.gross += p.gross; t.net += p.net; t.paye += p.paye; t.pe += p.pensionEmployee; t.pr += p.pensionEmployer; t.nhf += p.nhf; t.other += p.otherDeductions;
      const detail: SlipDetail = {
        basic: e.basic.toString(), housing: e.housing.toString(), transport: e.transport.toString(), other: e.otherAllowances.toString(),
        annualTaxable: toDecimalString(p.annualTaxable), annualTax: toDecimalString(p.annualTax), rentRelief: toDecimalString(p.rentRelief), oneOffTax: toDecimalString(p.oneOffTax),
        earnings: earnings.map((i) => ({ id: i.id, description: i.description, amount: i.amount.toString(), accountId: i.accountId, taxable: i.taxable })),
        oneOff: oneOffEarn.map((a) => ({ id: a.id, kind: a.kind, description: a.description, amount: a.amount.toString() })),
        deductions: [
          ...deductions.map((i) => ({ id: i.id, description: i.description, amount: i.amount.toString(), accountId: i.accountId })),
          ...oneOffDed.map((a) => ({ id: a.id, description: a.description, amount: a.amount.toString(), accountId: "" })),
        ],
        loans: loans.map((l) => ({ id: l.item.id, description: l.item.description, amount: toDecimalString(l.amount), accountId: l.item.accountId, balanceAfter: toDecimalString(l.balanceAfter) })),
      };
      return {
        tenantId: actor.tenantId, payRunId: run!.id, employeeId: e.id, departmentId: e.departmentId,
        gross: toDecimalString(p.gross), pensionEmployee: toDecimalString(p.pensionEmployee), pensionEmployer: toDecimalString(p.pensionEmployer),
        nhf: toDecimalString(p.nhf), paye: toDecimalString(p.paye), otherDeductions: toDecimalString(p.otherDeductions), net: toDecimalString(p.net), detail: detail as never,
      };
    });
    await tx.payslip.createMany({ data: slips });
    await tx.payRun.update({
      where: { id: run.id },
      data: { gross: toDecimalString(t.gross), net: toDecimalString(t.net), paye: toDecimalString(t.paye), pensionEmployee: toDecimalString(t.pe), pensionEmployer: toDecimalString(t.pr), nhf: toDecimalString(t.nhf), otherDeductions: toDecimalString(t.other) },
    });
    await auditTenant({ ...actor, action: "payroll.prepare", entityType: "PayRun", entityId: run.id, details: { period, group: groupKey || "general", employees: slips.length, gross: toDecimalString(t.gross) } }, tx);
    return run.id;
  }, TX);
}

async function postPayRunTx(tx: Tx, actor: Actor, id: string) {
  const run = await tx.payRun.findFirstOrThrow({ where: { id, tenantId: actor.tenantId }, include: { payslips: true } });
  const a = await resolveAccounts(tx, actor.tenantId, ["salaries", "pensionExpense", "payePayable", "pensionPayable", "nhfPayable", "netPayPayable", "otherDeductions"]);
  const debits = new Map<string, { accountId: string; departmentId: string | null; amount: Minor; label: string }>();
  const addDr = (accountId: string, dept: string | null, amount: Minor, label: string) => {
    if (amount <= 0n) return;
    const k = `${accountId}|${dept ?? ""}`;
    const cur = debits.get(k) ?? { accountId, departmentId: dept, amount: 0n, label };
    debits.set(k, { ...cur, amount: cur.amount + amount });
  };
  const credits = new Map<string, { amount: Minor; label: Set<string> }>();
  const addCr = (acct: string, amt: Minor, label: string) => {
    if (amt <= 0n) return;
    const m = credits.get(acct) ?? { amount: 0n, label: new Set<string>() };
    m.label.add(label);
    credits.set(acct, { amount: m.amount + amt, label: m.label });
  };
  for (const s of run.payslips) {
    const d = s.detail as unknown as SlipDetail;
    const dept = s.departmentId;
    // Earnings with their own expense account; the rest of gross is salaries
    const itemised = (d.earnings ?? []).reduce((t, e) => t + toMinor(e.amount), 0n);
    for (const e of d.earnings ?? []) addDr(e.accountId, dept, toMinor(e.amount), `Allowances ${run.period}`);
    addDr(a.salaries, dept, toMinor(s.gross) - itemised, `Gross pay ${run.period}`);
    addDr(a.pensionExpense, dept, toMinor(s.pensionEmployer), `Employer pension ${run.period}`);
    for (const x of d.deductions ?? []) addCr(x.accountId || a.otherDeductions, toMinor(x.amount), "Deductions");
    for (const l of d.loans ?? []) addCr(l.accountId, toMinor(l.amount), "Staff loan recoveries");
  }
  addCr(a.payePayable, toMinor(run.paye), "PAYE");
  addCr(a.pensionPayable, toMinor(run.pensionEmployee) + toMinor(run.pensionEmployer), "Pension (employee + employer)");
  addCr(a.nhfPayable, toMinor(run.nhf), "NHF");
  addCr(a.netPayPayable, toMinor(run.net), "Net salaries payable");
  const lines = [
    ...[...debits.values()].map((x) => ({ accountId: x.accountId, departmentId: x.departmentId, debit: x.amount, credit: 0n, description: x.label })),
    ...[...credits].map(([acct, m]) => ({ accountId: acct, departmentId: null, debit: 0n, credit: m.amount, description: `${[...m.label].join(", ")} ${run.period}` })),
  ];
  // Recover loans: balances must still cover the instalments calculated
  for (const s of run.payslips) for (const l of (s.detail as unknown as SlipDetail).loans ?? []) {
    await tx.$queryRaw`SELECT id FROM "EmployeeDeduction" WHERE id = ${l.id} FOR UPDATE`;
    const item = await tx.employeeDeduction.findFirstOrThrow({ where: { id: l.id, tenantId: actor.tenantId } });
    const left = toMinor(item.balance) - toMinor(l.amount);
    if (left < 0n) throw new UserError(`Loan "${item.description}" has less outstanding than this run recovers. Recalculate the pay run.`);
    await tx.employeeDeduction.update({ where: { id: item.id }, data: { balance: toDecimalString(left), active: left > 0n } });
  }
  const label = run.payGroupId ? `${run.period} (${(await tx.payGroup.findUnique({ where: { id: run.payGroupId } }))?.code ?? "group"})` : run.period;
  const j = await postSourceJournal(tx, actor, { date: run.payDate, description: `Payroll ${label}`, source: "PAYROLL", reference: `PAYROLL-${run.period}`, externalRef: `payrun:${run.id}`, lines });
  await tx.payRun.update({ where: { id }, data: { status: "POSTED", journalId: j.id, postedAt: new Date() } });
  await auditTenant({ ...actor, action: "payroll.post", entityType: "PayRun", entityId: id, details: { journal: j.number } }, tx);
  await emitEvent(tx, actor.tenantId, "payrun.posted", { payRunId: id, period: run.period, gross: run.gross.toString(), net: run.net.toString(), journalNumber: j.number });
  return j.number;
}

export async function submitPayRun(actor: Actor, id: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const run = await tx.payRun.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!run || run.status !== "DRAFT") throw new UserError("Only a draft pay run can be submitted.");
    if (await startApproval(tx, actor.tenantId, "PAYROLL", id, toMinor(run.gross))) {
      await tx.payRun.update({ where: { id }, data: { status: "PENDING_APPROVAL", submittedById: actor.userId } });
      return "Pay run submitted for approval.";
    }
    return `Pay run posted as ${await postPayRunTx(tx, actor, id)}.`;
  }, TX);
}

export async function approvePayRun(user: Approver, id: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const run = await tx.payRun.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!run || run.status !== "PENDING_APPROVAL") throw new UserError("This pay run is not awaiting approval.");
    const done = await recordApproval(tx, user, "PAYROLL", id, toMinor(run.gross), [run.createdById, run.submittedById]);
    return done ? `Fully approved and posted as ${await postPayRunTx(tx, user, id)}.` : "Approved. Waiting for the next approval level.";
  }, TX);
}

export async function rejectPayRun(user: Approver, id: string, reason: string) {
  await db.$transaction(async (tx) => {
    const run = await tx.payRun.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!run || run.status !== "PENDING_APPROVAL") throw new UserError("This pay run is not awaiting approval.");
    await recordRejection(tx, user, "PAYROLL", id, toMinor(run.gross), reason);
    await tx.payRun.update({ where: { id }, data: { status: "DRAFT", submittedById: null } });
  }, TX);
}

/** Pay net salaries from a bank account: Dr net salaries payable / Cr bank. */
export async function payNetSalaries(actor: Actor, id: string, bankAccountId: string, dateStr: string): Promise<string> {
  const date = parseDate(dateStr);
  return db.$transaction(async (tx) => {
    const run = await tx.payRun.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!run || run.status !== "POSTED") throw new UserError("Post the pay run before paying salaries.");
    if (run.paymentJournalId) throw new UserError("Net salaries for this pay run have already been paid.");
    const bank = await tx.bankAccount.findFirst({ where: { id: bankAccountId, tenantId: actor.tenantId } });
    if (!bank) throw new UserError("Select a bank account.");
    const a = await resolveAccounts(tx, actor.tenantId, ["netPayPayable"]);
    const j = await postSourceJournal(tx, actor, {
      date, description: `Net salaries paid ${run.period}`, source: "PAYROLL", reference: `PAYROLL-${run.period}`, externalRef: `payrun-pay:${run.id}`,
      lines: [
        { accountId: a.netPayPayable, debit: toMinor(run.net), credit: 0n, description: `Net salaries ${run.period}` },
        { accountId: bank.accountId, debit: 0n, credit: toMinor(run.net), description: `Net salaries ${run.period}` },
      ],
    });
    await tx.payRun.update({ where: { id }, data: { paymentJournalId: j.id } });
    return j.number;
  }, TX);
}

// ─────────────────────────── payslips ───────────────────────────

export async function loadPayslips(tenantId: string, runId: string, employeeId?: string) {
  return db.payslip.findMany({
    where: { tenantId, payRunId: runId, ...(employeeId ? { employeeId } : {}) },
    include: { employee: { include: { department: true, payGroup: true } }, payRun: true }, orderBy: { employee: { staffNo: "asc" } },
  });
}

export function payslipTable(s: Awaited<ReturnType<typeof loadPayslips>>[number], currency: string): ReportTable {
  const d = s.detail as unknown as SlipDetail;
  const m = (v: string | { toString(): string }) => toMinor(v);
  const e = s.employee;
  const rows: Row[] = [{ cells: ["Earnings"], style: "heading" }];
  const line = (label: string, v: Minor, indent = 1) => { if (v !== 0n) rows.push({ cells: [label, v], indent }); };
  line("Basic salary", m(d.basic)); line("Housing allowance", m(d.housing)); line("Transport allowance", m(d.transport)); line("Other allowances", m(d.other));
  for (const x of d.earnings ?? []) line(x.description + (x.taxable ? "" : " (non-taxable)"), m(x.amount));
  for (const x of d.oneOff ?? []) line(`${x.kind === "ARREARS" ? "Arrears" : "Bonus"}: ${x.description}`, m(x.amount));
  rows.push({ cells: ["Gross pay", m(s.gross)], style: "subtotal" });
  rows.push({ cells: ["Deductions"], style: "heading" });
  line("PAYE", m(s.paye)); line("Pension (employee)", m(s.pensionEmployee)); line("National Housing Fund", m(s.nhf));
  for (const x of d.deductions ?? []) line(x.description, m(x.amount));
  for (const x of d.loans ?? []) line(`Loan: ${x.description} (balance after ${formatMoney(m(x.balanceAfter))})`, m(x.amount));
  const totalDed = m(s.paye) + m(s.pensionEmployee) + m(s.nhf) + m(s.otherDeductions);
  rows.push({ cells: ["Total deductions", totalDed], style: "subtotal" });
  rows.push({ cells: ["Net pay", m(s.net)], style: "grand" });
  return {
    title: `Payslip · ${s.payRun.period}`,
    subtitle: [`Pay date ${s.payRun.payDate.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })} · amounts in ${currency}`],
    info: [
      ["Employee", `${e.staffNo} · ${e.name}`], ["Department", e.department ? `${e.department.code} ${e.department.name}` : "—"],
      ["Pay group", e.payGroup?.name ?? "General"], ["Tax ID", e.taxId ?? "—"],
      ["Pension PIN", `${e.pensionPin ?? "—"}${e.pfaName ? ` (${e.pfaName})` : ""}`], ["Bank", e.bankName ? `${e.bankName} ${e.bankAccountNo ?? ""}` : "—"],
    ],
    columns: [{ label: "", kind: "text" }, { label: "Amount", kind: "money" }],
    rows,
    notes: [
      `Employer pension contribution: ${formatMoney(m(s.pensionEmployer))}. Annual taxable income ${formatMoney(m(d.annualTaxable))} after rent relief ${formatMoney(m(d.rentRelief))}.`,
      ...(m(d.oneOffTax ?? "0") > 0n ? [`PAYE includes ${formatMoney(m(d.oneOffTax))} on one-off earnings, taxed at the marginal rate.`] : []),
    ],
  };
}
