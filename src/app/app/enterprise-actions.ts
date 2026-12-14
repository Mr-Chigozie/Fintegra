"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { dispatchOutbox } from "@/lib/services/outbox";
import { revalidatePath } from "next/cache";
import type { BudgetControl, PartyDocumentKind, SettlementKind } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTenantWrite, type TenantContext } from "@/lib/context";
import { UserError, fail, messageFor } from "@/lib/errors";
import { auditTenant } from "@/lib/audit";
import type { ModuleKey } from "@/lib/modules";
import type { Permission } from "@/lib/permissions";
import { toDecimalString, toMinor } from "@/lib/accounting/money";
import { percentToBp } from "@/lib/finance/calc";
import { ACCOUNT_ROLES, getPolicy, setPolicy, type AccountMap } from "@/lib/policies";
import type { PayrollPolicy } from "@/lib/finance/payroll";
import type { Actor } from "@/lib/services/ledger";
import { DOC_TYPES, type Approver } from "@/lib/services/approvals";
import { approveDocument, approveSettlement, cancelPostedDocument, cancelPostedSettlement, createSettlement, rejectDocument, rejectSettlement, saveDocument, submitDocument, voidDraftDocument } from "@/lib/services/subledger";
import { approveBudget, createBudget, rejectBudget, saveBudgetLines, submitBudget } from "@/lib/services/budget-workflow";
import { autoReconcile, createBankAccount, importStatement, matchManually, postStatementLine, unmatch } from "@/lib/services/treasury";
import { approvePayRun, payNetSalaries, preparePayRun, rejectPayRun, saveEmployee, submitPayRun } from "@/lib/services/payroll";
import { createApiKey, revokeApiKey, savePostingRule } from "@/lib/services/integration";
import { IMPORT_TEMPLATES, runImport, type ImportKind } from "@/lib/services/import";
import { LINE_ROWS } from "@/lib/forms";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const done = (path: string, msg: string): never => redirect(`${path}${path.includes("?") ? "&" : "?"}ok=${encodeURIComponent(msg)}`);
const actorOf = (ctx: TenantContext): Actor => ({ tenantId: ctx.tenant.id, userId: ctx.user.id, userName: ctx.user.name });
const approverOf = (ctx: TenantContext): Approver => ({ ...actorOf(ctx), roleId: ctx.user.roleId });
const base = (kind: PartyDocumentKind | SettlementKind) => (kind === "INVOICE" || kind === "RECEIPT" ? "/app/revenue" : "/app/expenditure");
const modFor = (kind: PartyDocumentKind | SettlementKind): ModuleKey => (kind === "INVOICE" || kind === "RECEIPT" ? "receivables" : "payables");
const permFor = (kind: PartyDocumentKind | SettlementKind): Permission => (kind === "INVOICE" || kind === "RECEIPT" ? "revenue.manage" : "expenditure.manage");

/** Run an action, redirecting back with ?error= on failure and ?ok= on success. */
async function run(back: string, fn: () => Promise<{ to?: string; msg: string }>): Promise<never> {
  let res: { to?: string; msg: string };
  try { res = await fn(); } catch (e) { fail(back, e); }
  revalidatePath("/app", "layout");
  // Webhook notifications written by the action are sent after the response
  after(() => dispatchOutbox());
  return done(res.to ?? back, res.msg);
}

// ─────────────────────────── Parties ───────────────────────────

export async function savePartyAction(form: FormData) {
  const kind = str(form, "kind") === "SUPPLIER" ? "SUPPLIER" : "CUSTOMER";
  const back = kind === "CUSTOMER" ? "/app/revenue" : "/app/expenditure";
  await run(back, async () => {
    const ctx = await requireTenantWrite(kind === "CUSTOMER" ? "revenue.manage" : "expenditure.manage", kind === "CUSTOMER" ? "receivables" : "payables");
    const code = str(form, "code").toUpperCase();
    if (!/^[A-Z0-9-]{2,20}$/.test(code) || !str(form, "name")) throw new UserError("Enter a code (2–20 letters, digits or hyphens) and a name.");
    const terms = Number(str(form, "paymentTermsDays") || 30);
    if (!Number.isInteger(terms) || terms < 0 || terms > 365) throw new UserError("Payment terms must be 0–365 days.");
    const data = {
      code, name: str(form, "name"), email: str(form, "email") || null, phone: str(form, "phone") || null, tin: str(form, "tin") || null,
      address: str(form, "address") || null, bankName: str(form, "bankName") || null, bankAccountNo: str(form, "bankAccountNo") || null, paymentTermsDays: terms,
    };
    const p = await db.party.create({ data: { ...data, tenantId: ctx.tenant.id, kind } });
    await auditTenant({ ...actorOf(ctx), action: `${kind.toLowerCase()}.create`, entityType: "Party", entityId: p.id, details: data });
    return { msg: `${kind === "CUSTOMER" ? "Customer" : "Supplier"} ${code} added.` };
  });
}

// ─────────────────────────── Invoices & bills ───────────────────────────


export async function saveDocumentAction(form: FormData) {
  const kind = (str(form, "kind") === "BILL" ? "BILL" : "INVOICE") as PartyDocumentKind;
  const id = str(form, "id") || undefined;
  const back = id ? `${base(kind)}/documents/${id}` : `${base(kind)}/documents/new`;
  await run(back, async () => {
    const ctx = await requireTenantWrite(permFor(kind), modFor(kind));
    const lines = Array.from({ length: LINE_ROWS }, (_, i) => ({
      accountId: str(form, `l${i}.accountId`), departmentId: str(form, `l${i}.departmentId`) || null, description: str(form, `l${i}.description`),
      quantity: str(form, `l${i}.quantity`) || "1", unitPrice: str(form, `l${i}.unitPrice`), taxRateBp: (() => { try { return percentToBp(str(form, `l${i}.vat`) || "0"); } catch (e) { throw new UserError(`Line ${i + 1}: ${(e as Error).message}`); } })(),
    }));
    const docId = await saveDocument(actorOf(ctx), kind, {
      partyId: str(form, "partyId"), date: str(form, "date"), dueDate: str(form, "dueDate") || undefined,
      reference: str(form, "reference"), description: str(form, "description"), lines,
    }, id);
    let msg = "Draft saved.";
    if (str(form, "intent") === "submit") {
      const r = await submitDocument(actorOf(ctx), docId);
      msg = [r.message, ...r.warnings.map((w) => `Budget warning: ${w}`)].join(" ");
    }
    return { to: `${base(kind)}/documents/${docId}`, msg };
  });
}

export async function documentWorkflowAction(form: FormData) {
  const id = str(form, "id");
  const intent = str(form, "intent");
  const kind = (str(form, "kind") === "BILL" ? "BILL" : "INVOICE") as PartyDocumentKind;
  const back = `${base(kind)}/documents/${id}`;
  await run(back, async () => {
    if (intent === "submit") {
      const ctx = await requireTenantWrite(permFor(kind), modFor(kind));
      const r = await submitDocument(actorOf(ctx), id);
      return { msg: [r.message, ...r.warnings.map((w) => `Budget warning: ${w}`)].join(" ") };
    }
    if (intent === "void") {
      const ctx = await requireTenantWrite(permFor(kind), modFor(kind));
      await voidDraftDocument(actorOf(ctx), id);
      return { msg: "Draft voided." };
    }
    if (intent === "cancel") {
      const ctx = await requireTenantWrite("journal.reverse", modFor(kind));
      await cancelPostedDocument(actorOf(ctx), id, str(form, "date"), str(form, "reason"));
      return { msg: "Cancelled. The ledger entry has been reversed." };
    }
    const ctx = await requireTenantWrite("documents.approve", modFor(kind));
    if (intent === "approve") return { msg: await approveDocument(approverOf(ctx), id, str(form, "comment")) };
    if (intent === "reject") { await rejectDocument(approverOf(ctx), id, str(form, "reason")); return { msg: "Returned to the preparer as a draft." }; }
    throw new UserError("Unknown action.");
  });
}

// ─────────────────────────── Receipts & payments ───────────────────────────

export async function createSettlementAction(form: FormData) {
  const kind = (str(form, "kind") === "PAYMENT" ? "PAYMENT" : "RECEIPT") as SettlementKind;
  const back = `${base(kind)}/settlements/new?party=${encodeURIComponent(str(form, "partyId"))}`;
  await run(back, async () => {
    const ctx = await requireTenantWrite(permFor(kind), modFor(kind));
    const allocations = [...form.keys()].filter((k) => k.startsWith("alloc:")).map((k) => ({ documentId: k.slice(6), amount: str(form, k) }));
    const r = await createSettlement(actorOf(ctx), {
      kind, partyId: str(form, "partyId"), bankAccountId: str(form, "bankAccountId"), date: str(form, "date"),
      reference: str(form, "reference"), description: str(form, "description"), wht: str(form, "wht") || "0", allocations,
    });
    return { to: `${base(kind)}/settlements/${r.id}`, msg: r.message };
  });
}

export async function settlementWorkflowAction(form: FormData) {
  const id = str(form, "id");
  const kind = (str(form, "kind") === "PAYMENT" ? "PAYMENT" : "RECEIPT") as SettlementKind;
  await run(`${base(kind)}/settlements/${id}`, async () => {
    if (str(form, "intent") === "cancel") {
      const c = await requireTenantWrite("journal.reverse", modFor(kind));
      await cancelPostedSettlement(actorOf(c), id, str(form, "date"), str(form, "reason"));
      return { msg: "Cancelled. The ledger entry has been reversed and the documents reopened." };
    }
    const ctx = await requireTenantWrite("documents.approve", modFor(kind));
    if (str(form, "intent") === "approve") return { msg: await approveSettlement(approverOf(ctx), id, str(form, "comment")) };
    await rejectSettlement(approverOf(ctx), id, str(form, "reason"));
    return { msg: "Rejected and cancelled." };
  });
}

// ─────────────────────────── Budgets ───────────────────────────

const controlOf = (v: string): BudgetControl => (["NONE", "WARN", "BLOCK"].includes(v) ? (v as BudgetControl) : "WARN");

export async function createBudgetAction(form: FormData) {
  await run("/app/budgets", async () => {
    const ctx = await requireTenantWrite("budget.manage", "budgets");
    const id = await createBudget(actorOf(ctx), { fiscalYearId: str(form, "fiscalYearId"), name: str(form, "name"), control: controlOf(str(form, "control")), copyFromId: str(form, "copyFromId") || undefined });
    return { to: `/app/budgets/${id}`, msg: "Budget created. Add allocations below." };
  });
}

export async function saveBudgetLinesAction(form: FormData) {
  const id = str(form, "id");
  await run(`/app/budgets/${id}`, async () => {
    const ctx = await requireTenantWrite("budget.manage", "budgets");
    const n = Number(str(form, "rows"));
    const rows = Array.from({ length: Math.min(n, 500) }, (_, i) => ({ accountId: str(form, `acc${i}`), departmentId: str(form, `dept${i}`), amount: str(form, `amt${i}`) }));
    await saveBudgetLines(actorOf(ctx), id, rows, controlOf(str(form, "control")));
    if (str(form, "intent") === "submit") return { msg: await submitBudget(actorOf(ctx), id) };
    return { msg: "Budget saved." };
  });
}

export async function budgetWorkflowAction(form: FormData) {
  const id = str(form, "id");
  await run(`/app/budgets/${id}`, async () => {
    const intent = str(form, "intent");
    if (intent === "submit") { const ctx = await requireTenantWrite("budget.manage", "budgets"); return { msg: await submitBudget(actorOf(ctx), id) }; }
    const ctx = await requireTenantWrite("documents.approve", "budgets");
    if (intent === "approve") return { msg: await approveBudget(approverOf(ctx), id) };
    await rejectBudget(approverOf(ctx), id, str(form, "reason"));
    return { msg: "Budget returned to draft." };
  });
}

// ─────────────────────────── Treasury ───────────────────────────

export async function createBankAccountAction(form: FormData) {
  await run("/app/treasury", async () => {
    const ctx = await requireTenantWrite("treasury.manage", "banking");
    await createBankAccount(actorOf(ctx), { name: str(form, "name"), bankName: str(form, "bankName"), accountNumber: str(form, "accountNumber"), accountId: str(form, "accountId") });
    return { msg: "Bank account added." };
  });
}

export async function treasuryReconAction(form: FormData) {
  const bankId = str(form, "bankAccountId");
  await run(`/app/treasury/${bankId}`, async () => {
    const ctx = await requireTenantWrite("treasury.manage", "banking");
    const a = actorOf(ctx);
    switch (str(form, "intent")) {
      case "import": return { msg: `${await importStatement(a, bankId, String(form.get("csv") ?? ""))} statement line(s) imported.` };
      case "auto": return { msg: `${await autoReconcile(a, bankId)} line(s) matched automatically.` };
      case "match": await matchManually(a, str(form, "statementLineId"), str(form, "journalLineId")); return { msg: "Matched." };
      case "unmatch": await unmatch(a, str(form, "statementLineId")); return { msg: "Match removed." };
      case "post": await postStatementLine(a, str(form, "statementLineId"), str(form, "accountId")); return { msg: "Statement item posted to the ledger and matched." };
      default: throw new UserError("Unknown action.");
    }
  });
}

export async function forecastItemAction(form: FormData) {
  await run("/app/treasury", async () => {
    const ctx = await requireTenantWrite("treasury.manage", "banking");
    if (str(form, "intent") === "delete") {
      await db.cashForecastItem.deleteMany({ where: { id: str(form, "id"), tenantId: ctx.tenant.id } });
      return { msg: "Forecast item removed." };
    }
    const date = str(form, "date");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !str(form, "description")) throw new UserError("Enter a date and description.");
    let amt;
    try { amt = toMinor(str(form, "amount")); } catch { throw new UserError("Enter a valid amount."); }
    if (amt <= 0n) throw new UserError("Enter a positive amount and choose inflow or outflow.");
    const signed = str(form, "direction") === "out" ? -amt : amt;
    await db.cashForecastItem.create({ data: { tenantId: ctx.tenant.id, date: new Date(`${date}T00:00:00Z`), description: str(form, "description"), amount: toDecimalString(signed) } });
    return { msg: "Forecast item added." };
  });
}

// ─────────────────────────── Payroll ───────────────────────────

export async function saveEmployeeAction(form: FormData) {
  const id = str(form, "id") || undefined;
  await run(id ? `/app/payroll/employees/${id}` : "/app/payroll", async () => {
    const ctx = await requireTenantWrite("payroll.manage", "payroll");
    await saveEmployee(actorOf(ctx), {
      staffNo: str(form, "staffNo"), name: str(form, "name"), email: str(form, "email"), departmentId: str(form, "departmentId"), payGroupId: str(form, "payGroupId"), pfaName: str(form, "pfaName"),
      basic: str(form, "basic"), housing: str(form, "housing"), transport: str(form, "transport"), otherAllowances: str(form, "otherAllowances"), annualRent: str(form, "annualRent"),
      pensionPin: str(form, "pensionPin"), taxId: str(form, "taxId"), nhfMember: form.get("nhfMember") === "on",
      bankName: str(form, "bankName"), bankAccountNo: str(form, "bankAccountNo"), active: id ? form.get("active") === "on" : true,
    }, id);
    return { to: "/app/payroll", msg: "Employee saved." };
  });
}

export async function payRunAction(form: FormData) {
  const id = str(form, "id");
  const intent = str(form, "intent");
  await run(id ? `/app/payroll/runs/${id}` : "/app/payroll", async () => {
    if (intent === "prepare") {
      const ctx = await requireTenantWrite("payroll.manage", "payroll");
      const runId = await preparePayRun(actorOf(ctx), str(form, "period"), str(form, "payDate"), str(form, "payGroupId") || undefined);
      return { to: `/app/payroll/runs/${runId}`, msg: "Pay run calculated. Review the payslips, then submit." };
    }
    if (intent === "submit") { const ctx = await requireTenantWrite("payroll.manage", "payroll"); return { msg: await submitPayRun(actorOf(ctx), id) }; }
    if (intent === "pay") { const ctx = await requireTenantWrite("treasury.manage", "payroll"); return { msg: `Net salaries paid: ${await payNetSalaries(actorOf(ctx), id, str(form, "bankAccountId"), str(form, "date"))}.` }; }
    const ctx = await requireTenantWrite("documents.approve", "payroll");
    if (intent === "approve") return { msg: await approvePayRun(approverOf(ctx), id) };
    await rejectPayRun(approverOf(ctx), id, str(form, "reason"));
    return { msg: "Pay run returned to draft." };
  });
}

// ─────────────────────────── Integrations ───────────────────────────

/** Returns the new key once, to a client component; it is never stored or put in a URL. */
export async function createApiKeyAction(_prev: { key?: string; error?: string } | undefined, form: FormData): Promise<{ key?: string; error?: string }> {
  try {
    const ctx = await requireTenantWrite("integrations.manage", "integrations");
    const key = await createApiKey(actorOf(ctx), str(form, "name"));
    revalidatePath("/app/integrations");
    return { key };
  } catch (e) {
    return { error: messageFor(e) };
  }
}

export async function integrationAction(form: FormData) {
  await run("/app/integrations", async () => {
    const ctx = await requireTenantWrite("integrations.manage", "integrations");
    if (str(form, "intent") === "revoke") { await revokeApiKey(actorOf(ctx), str(form, "id")); return { msg: "Key revoked." }; }
    await savePostingRule(actorOf(ctx), {
      eventCode: str(form, "eventCode"), description: str(form, "description"),
      debitAccountCode: str(form, "debitAccountCode"), creditAccountCode: str(form, "creditAccountCode"), active: form.get("active") === "on",
    });
    return { msg: "Transaction rule saved." };
  });
}

// ─────────────────────────── Policies (configuration engine) ───────────────────────────

export async function approvalRuleAction(form: FormData) {
  const back = str(form, "back").startsWith("/app/configuration") ? str(form, "back") : "/app/configuration";
  await run(back, async () => {
    const ctx = await requireTenantWrite("policies.manage");
    if (str(form, "intent") === "delete") {
      const r = await db.approvalRule.findFirst({ where: { id: str(form, "id"), tenantId: ctx.tenant.id } });
      if (!r) throw new UserError("Rule not found.");
      await db.approvalRule.update({ where: { id: r.id }, data: { active: false } });
      await auditTenant({ ...actorOf(ctx), action: "approval_rule.deactivate", entityType: "ApprovalRule", entityId: r.id });
      return { msg: "Rule removed." };
    }
    const docType = str(form, "docType");
    if (!(docType in DOC_TYPES)) throw new UserError("Choose a document type.");
    const level = Number(str(form, "level"));
    if (!Number.isInteger(level) || level < 1 || level > 9) throw new UserError("Level must be 1–9.");
    const role = await db.role.findFirst({ where: { id: str(form, "roleId"), tenantId: ctx.tenant.id } });
    if (!role) throw new UserError("Choose a role.");
    let min;
    try { min = toMinor(str(form, "minAmount") || "0"); } catch { throw new UserError("Enter a valid amount."); }
    let departmentId: string | null = null, deptLabel: string | null = null;
    if (str(form, "departmentId")) {
      const d = await db.department.findFirst({ where: { id: str(form, "departmentId"), tenantId: ctx.tenant.id } });
      if (!d) throw new UserError("Choose a valid department.");
      departmentId = d.id; deptLabel = d.code;
    }
    let approverUserId: string | null = null, approverName: string | null = null;
    if (str(form, "approverUserId")) {
      const u = await db.user.findFirst({ where: { id: str(form, "approverUserId"), tenantId: ctx.tenant.id, active: true } });
      if (!u) throw new UserError("Choose an active user.");
      if (u.roleId !== role.id) throw new UserError(`${u.name} does not hold the ${role.name} role. Choose someone with that role, or change their role first.`);
      approverUserId = u.id; approverName = u.name;
    }
    if (await db.approvalRule.findFirst({ where: { tenantId: ctx.tenant.id, docType, level, departmentId, active: true, minAmount: toDecimalString(min) } }))
      throw new UserError("That chain already has a rule at this level from this amount. Remove it first or use a different threshold.");
    const r = await db.approvalRule.create({ data: { tenantId: ctx.tenant.id, docType, level, roleId: role.id, minAmount: toDecimalString(min), departmentId, approverUserId } });
    await auditTenant({ ...actorOf(ctx), action: "approval_rule.create", entityType: "ApprovalRule", entityId: r.id, details: { docType, level, role: role.name, minAmount: toDecimalString(min), department: deptLabel, approver: approverName } });
    return { msg: "Approval rule added." };
  });
}

export async function savePoliciesAction(form: FormData) {
  await run("/app/configuration", async () => {
    const ctx = await requireTenantWrite("policies.manage");
    const tid = ctx.tenant.id;
    const section = str(form, "section");
    if (section === "accounts") {
      const codes = new Set((await db.account.findMany({ where: { tenantId: tid, isPostable: true, isActive: true } })).map((a) => a.code));
      const map = Object.fromEntries(Object.keys(ACCOUNT_ROLES).map((k) => {
        const v = str(form, `acct:${k}`);
        if (!codes.has(v)) throw new UserError(`${ACCOUNT_ROLES[k as keyof typeof ACCOUNT_ROLES].label}: ${v || "(blank)"} is not an active postable account.`);
        return [k, v];
      })) as AccountMap;
      await setPolicy(tid, "accounts", map);
    } else if (section === "payroll") {
      const cur = await getPolicy(tid, "payroll");
      const bp = (k: string) => { try { return percentToBp(str(form, k)); } catch { throw new UserError(`Invalid rate for ${k}.`); } };
      const bands = String(form.get("bands") ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i) => {
        const [w, r] = l.split(/[,@\s]+/).filter(Boolean);
        if (!w || r === undefined) throw new UserError(`Tax band ${i + 1}: write "width, rate%" (use "rest" for the last band).`);
        const width = /^rest$/i.test(w) ? null : (() => { try { return toDecimalString(toMinor(w)); } catch { throw new UserError(`Tax band ${i + 1}: invalid width.`); } })();
        return { width, rateBp: (() => { try { return percentToBp(r.replace("%", "")); } catch { throw new UserError(`Tax band ${i + 1}: invalid rate.`); } })() };
      });
      if (!bands.length || bands.slice(0, -1).some((b) => b.width === null) || bands.at(-1)!.width !== null) throw new UserError('Tax bands: the last band (and only the last) must be "rest".');
      let cap;
      try { cap = toDecimalString(toMinor(str(form, "rentReliefCap") || "0")); } catch { throw new UserError("Invalid rent relief cap."); }
      const policy: PayrollPolicy = { ...cur, bands, pensionEmployeeBp: bp("pensionEmployee"), pensionEmployerBp: bp("pensionEmployer"), nhfBp: bp("nhf"), rentReliefBp: bp("rentRelief"), rentReliefCap: cap };
      await setPolicy(tid, "payroll", policy);
    } else if (section === "documents") {
      const days = (k: string) => { const n = Number(str(form, k)); if (!Number.isInteger(n) || n < 0 || n > 365) throw new UserError("Terms must be 0–365 days."); return n; };
      let vat;
      try { vat = percentToBp(str(form, "vat")); } catch { throw new UserError("Invalid VAT rate."); }
      await setPolicy(tid, "documents", { vatRateBp: vat, invoiceTermsDays: days("invoiceTermsDays"), billTermsDays: days("billTermsDays") });
    } else throw new UserError("Unknown section.");
    await auditTenant({ ...actorOf(ctx), action: `policy.${section}.update`, entityType: "TenantSetting", entityId: section });
    return { msg: "Policy saved." };
  });
}

// ─────────────────────────── Import ───────────────────────────

export async function importAction(form: FormData) {
  const kind = str(form, "kind") as ImportKind;
  await run(`/app/import?kind=${kind}`, async () => {
    if (!(kind in IMPORT_TEMPLATES)) throw new UserError("Choose what to import.");
    const ctx = await requireTenantWrite("data.import", "import");
    // An uploaded .csv file takes precedence over pasted text.
    const file = form.get("file");
    let csv = String(form.get("csv") ?? "");
    if (file && typeof file === "object" && "size" in file && file.size > 0) {
      if (file.size > 5 * 1024 * 1024) throw new UserError("The file is larger than 5 MB. Split it into smaller files.");
      csv = (await file.text()).replace(/^\uFEFF/, "");
    }
    return { msg: await runImport(actorOf(ctx), kind, csv, { date: str(form, "date"), mode: str(form, "mode"), canPost: ctx.permissions.has("journal.post") }) };
  });
}
