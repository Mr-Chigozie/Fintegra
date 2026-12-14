"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { dispatchOutbox } from "@/lib/services/outbox";
import type { EmployeeItemKind, FacilityKind, TaxKind } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTenantWrite, type TenantContext } from "@/lib/context";
import { UserError, fail, messageFor } from "@/lib/errors";
import { auditTenant } from "@/lib/audit";
import type { Actor } from "@/lib/services/ledger";
import type { Approver } from "@/lib/services/approvals";
import { MEASURES, validateDefinition, type LayoutColumn, type LayoutRow, type Measure, type StatementDefinition } from "@/lib/reporting/layout";
import { DATASETS, validateTable, type TableDefinition } from "@/lib/reporting/datasets";
import { STATEMENT_TEMPLATES, TABLE_TEMPLATES } from "@/lib/reporting/templates";
import { reportMeta } from "@/lib/reporting/build";
import { toPdf } from "@/lib/reporting/pdf";
import { sendMail } from "@/lib/mail";
import { statementOfAccount, statementOfAccountTable } from "@/lib/services/statements";
import { approveRemittance, createRemittance, rejectRemittance, TAX_KINDS } from "@/lib/services/tax";
import { addAdjustment, loadPayslips, payslipTable, removeAdjustment, saveEmployeeItem, savePayGroup, stopEmployeeItem } from "@/lib/services/payroll";
import { accrueAll, accrueInterest, createFacility, postRevaluation, saveRate, setAccountCurrency, settleFacility } from "@/lib/services/registers";
import { createWebhook, deliverPending, retryDelivery, setWebhookActive } from "@/lib/services/webhooks";
import { addGroupAdjustment, createGroup, decideMembership, deleteGroupAdjustment, inviteMember, removeMember, updateEliminations } from "@/lib/services/consolidation";
import { reportRange } from "@/lib/reports";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const actorOf = (ctx: TenantContext): Actor => ({ tenantId: ctx.tenant.id, userId: ctx.user.id, userName: ctx.user.name });
const approverOf = (ctx: TenantContext): Approver => ({ ...actorOf(ctx), roleId: ctx.user.roleId });

async function run(back: string, fn: () => Promise<{ to?: string; msg: string }>): Promise<never> {
  let res: { to?: string; msg: string };
  try { res = await fn(); } catch (e) { fail(back, e); }
  revalidatePath("/app", "layout");
  after(() => dispatchOutbox());
  const to = res.to ?? back;
  redirect(`${to}${to.includes("?") ? "&" : "?"}ok=${encodeURIComponent(res.msg)}`);
}

// ─────────────────────────── Report designer ───────────────────────────

export async function createLayoutAction(form: FormData) {
  await run("/app/reports/designer", async () => {
    const ctx = await requireTenantWrite("reports.design", "report_designer");
    const template = str(form, "template");
    const name = str(form, "name");
    let code = str(form, "code").toUpperCase();
    if (!code) {
      // No code given: derive one from the template (or name) and make it unique.
      const base = (template.startsWith("blank") ? (name || "LAYOUT") : template).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "LAYOUT";
      const taken = new Set((await db.reportLayout.findMany({ where: { tenantId: ctx.tenant.id, code: { startsWith: base } }, select: { code: true } })).map((l) => l.code));
      code = base;
      for (let n = 2; taken.has(code); n++) code = `${base}-${n}`;
    }
    if (!/^[A-Z0-9-]{2,30}$/.test(code)) throw new UserError("Code: 2–30 letters, digits or hyphens.");
    if (await db.reportLayout.findFirst({ where: { tenantId: ctx.tenant.id, code } })) throw new UserError(`A layout with code ${code} already exists.`);
    let kind: "STATEMENT" | "TABLE", dataset: string | null = null, definition: StatementDefinition | TableDefinition, description = "";
    const st = STATEMENT_TEMPLATES.find((t) => t.code === template);
    const tt = TABLE_TEMPLATES.find((t) => t.code === template);
    if (st) { kind = "STATEMENT"; definition = st.definition; description = st.description; }
    else if (tt) { kind = "TABLE"; dataset = tt.dataset; definition = tt.definition; description = tt.description; }
    else if (template === "blank-statement") { kind = "STATEMENT"; definition = { basis: "PERIOD", columns: [{ label: "Actual", measure: "ACTUAL" }], rows: [{ id: "income", type: "accounts", label: "Income", select: "type:INCOME", sign: -1, detail: true }] }; }
    else if (template.startsWith("blank-table:") && DATASETS[template.slice(12)]) {
      kind = "TABLE"; dataset = template.slice(12);
      definition = { columns: DATASETS[dataset].fields.slice(0, 6).map((f) => ({ field: f.key })), totals: true, filters: {} };
    } else throw new UserError("Choose a starting point.");
    const l = await db.reportLayout.create({
      data: { tenantId: ctx.tenant.id, code, name: name || st?.name || tt?.name || code, kind, dataset, definition: definition as never, description, createdById: ctx.user.id },
    });
    await auditTenant({ ...actorOf(ctx), action: "report_layout.create", entityType: "ReportLayout", entityId: l.id, details: { code, template } });
    return { to: `/app/reports/designer/${l.id}`, msg: "Layout created. Adjust it below, then run it." };
  });
}

function parseStatementForm(form: FormData): StatementDefinition {
  const basis = str(form, "basis") === "BALANCE" ? "BALANCE" : "PERIOD";
  const columns: LayoutColumn[] = [];
  for (let i = 0; i < 8; i++) {
    const measure = str(form, `col_measure_${i}`) as Measure;
    const label = str(form, `col_label_${i}`);
    if (!measure || !(measure in MEASURES)) continue;
    columns.push({ label: label || MEASURES[measure], measure, ...(str(form, `col_dept_${i}`) ? { department: str(form, `col_dept_${i}`).toUpperCase() } : {}) });
  }
  const n = Math.min(Number(str(form, "rowCount")) || 0, 200);
  const rows: (LayoutRow & { order: number })[] = [];
  for (let i = 0; i < n; i++) {
    const type = str(form, `row_type_${i}`) as LayoutRow["type"];
    if (!type || form.get(`row_delete_${i}`) === "on") continue;
    const label = str(form, `row_label_${i}`);
    if (type !== "blank" && !label) continue;
    const row: LayoutRow & { order: number } = { order: Number(str(form, `row_order_${i}`)) || i + 1, type, label };
    const id = str(form, `row_id_${i}`);
    if (id) row.id = id;
    if (type === "accounts") { row.select = str(form, `row_select_${i}`); row.sign = str(form, `row_sign_${i}`) === "-1" ? -1 : 1; row.detail = form.get(`row_detail_${i}`) === "on"; }
    if (type === "formula") row.formula = str(form, `row_formula_${i}`);
    const style = str(form, `row_style_${i}`) as LayoutRow["style"];
    if (style && style !== "normal") row.style = style;
    if (form.get(`row_hide_${i}`) === "on") row.hideIfZero = true;
    const indent = Number(str(form, `row_indent_${i}`));
    if (indent > 0) row.indent = Math.min(indent, 3);
    rows.push(row);
  }
  rows.sort((a, b) => a.order - b.order);
  return { basis, columns, rows: rows.map(({ order: _o, ...r }) => r), ...(str(form, "notes") ? { notes: str(form, "notes") } : {}) };
}

function parseTableForm(form: FormData, dataset: string): TableDefinition {
  const ds = DATASETS[dataset];
  const cols = ds.fields
    .filter((f) => form.get(`fld_on_${f.key}`) === "on")
    .map((f, i) => ({ field: f.key, label: str(form, `fld_label_${f.key}`) || undefined, order: Number(str(form, `fld_order_${f.key}`)) || 100 + i }))
    .sort((a, b) => a.order - b.order)
    .map(({ order: _o, ...c }) => c);
  const filters: Record<string, string> = {};
  for (const f of ds.filters) { const v = str(form, `filter_${f.key}`); if (v) filters[f.key] = v; }
  return {
    columns: cols, sortBy: str(form, "sortBy") || undefined, sortDir: str(form, "sortDir") === "desc" ? "desc" : "asc",
    groupBy: str(form, "groupBy") || undefined, groupBy2: str(form, "groupBy2") || undefined,
    totals: form.get("totals") === "on", ...(form.get("balances") === "on" ? { balances: true } : {}), filters,
  };
}

export async function saveLayoutAction(form: FormData) {
  const id = str(form, "id");
  await run(`/app/reports/designer/${id}`, async () => {
    const ctx = await requireTenantWrite("reports.design", "report_designer");
    const l = await db.reportLayout.findFirst({ where: { id, tenantId: ctx.tenant.id } });
    if (!l) throw new UserError("Layout not found.");
    if (str(form, "intent") === "archive") {
      await db.reportLayout.update({ where: { id }, data: { active: !l.active } });
      await auditTenant({ ...actorOf(ctx), action: l.active ? "report_layout.archive" : "report_layout.restore", entityType: "ReportLayout", entityId: id });
      return { to: "/app/reports/designer", msg: l.active ? "Layout archived." : "Layout restored." };
    }
    let definition: StatementDefinition | TableDefinition;
    if (l.kind === "STATEMENT") {
      definition = parseStatementForm(form);
      const errors = validateDefinition(definition);
      if (errors.length) throw new UserError(errors.slice(0, 4).join(" "));
    } else {
      definition = parseTableForm(form, l.dataset!);
      const errors = validateTable(l.dataset!, definition);
      if (errors.length) throw new UserError(errors.join(" "));
    }
    const name = str(form, "name") || l.name;
    await db.reportLayout.update({ where: { id }, data: { name, description: str(form, "description") || null, definition: definition as never } });
    await auditTenant({ ...actorOf(ctx), action: "report_layout.update", entityType: "ReportLayout", entityId: id, details: { code: l.code } });
    const extra = str(form, "intent") === "addRows" ? "&rows=" + (Number(str(form, "rowCount")) + 5) : "";
    return { to: str(form, "intent") === "run" ? `/app/reports/custom/${id}` : `/app/reports/designer/${id}?saved=1${extra}`, msg: "Layout saved." };
  });
}

// ─────────────────────────── Statements of account ───────────────────────────

export async function emailStatementAction(form: FormData) {
  const party = str(form, "party");
  const back = `/app/statements?party=${party}&from=${str(form, "from")}&to=${str(form, "to")}`;
  await run(back, async () => {
    const p = await db.party.findFirst({ where: { id: party } });
    const ctx = await requireTenantWrite(p?.kind === "SUPPLIER" ? "expenditure.manage" : "revenue.manage");
    const range = reportRange({ from: str(form, "from"), to: str(form, "to") }, ctx.tenant.fyStartMonth);
    const soa = await statementOfAccount(ctx.tenant.id, party, range.from, range.to);
    if (!soa) throw new UserError("Customer or supplier not found.");
    const to = str(form, "email") || soa.party.email;
    if (!to) throw new UserError("This party has no email address. Enter one.");
    const pdf = await toPdf(statementOfAccountTable(soa, range.from, range.to, ctx.tenant.baseCurrency), reportMeta(ctx));
    await sendMail({
      tenantId: ctx.tenant.id, userId: ctx.user.id, to, replyTo: ctx.tenant.email,
      subject: `Statement of account ${range.toStr} · ${ctx.tenant.legalName || ctx.tenant.name}`,
      text: `Dear ${soa.party.name},\n\nPlease find attached your statement of account as at ${range.toStr}.\n\nRegards,\n${ctx.tenant.legalName || ctx.tenant.name}`,
      attachments: [{ filename: `statement-${soa.party.code}-${range.toStr}.pdf`, content: pdf, contentType: "application/pdf" }],
      entityType: "Party", entityId: soa.party.id,
    });
    await auditTenant({ ...actorOf(ctx), action: "statement.email", entityType: "Party", entityId: soa.party.id, details: { to, asAt: range.toStr } });
    return { msg: `Statement emailed to ${to}.` };
  });
}

// ─────────────────────────── Tax ───────────────────────────

export async function createRemittanceAction(form: FormData) {
  await run("/app/tax?tab=remit", async () => {
    const ctx = await requireTenantWrite("tax.manage", "tax");
    const kind = str(form, "kind") as TaxKind;
    if (!(kind in TAX_KINDS)) throw new UserError("Choose the tax.");
    const r = await createRemittance(actorOf(ctx), { kind, from: str(form, "from"), to: str(form, "to"), date: str(form, "date"), bankAccountId: str(form, "bankAccountId"), reference: str(form, "reference") });
    return { to: `/app/tax/remittances/${r.id}`, msg: r.message };
  });
}

export async function remittanceWorkflowAction(form: FormData) {
  const id = str(form, "id");
  await run(`/app/tax/remittances/${id}`, async () => {
    const ctx = await requireTenantWrite("documents.approve", "tax");
    if (str(form, "intent") === "approve") return { msg: await approveRemittance(approverOf(ctx), id) };
    await rejectRemittance(approverOf(ctx), id, str(form, "reason"));
    return { msg: "Remittance returned and cancelled." };
  });
}

// ─────────────────────────── Payroll ───────────────────────────

export async function payGroupAction(form: FormData) {
  await run("/app/payroll", async () => {
    const ctx = await requireTenantWrite("payroll.manage", "payroll");
    await savePayGroup(actorOf(ctx), str(form, "code"), str(form, "name"));
    return { msg: "Pay group saved." };
  });
}

export async function employeeItemAction(form: FormData) {
  const employeeId = str(form, "employeeId");
  await run(`/app/payroll/employees/${employeeId}`, async () => {
    const ctx = await requireTenantWrite("payroll.manage", "payroll");
    if (str(form, "intent") === "stop") { await stopEmployeeItem(actorOf(ctx), str(form, "id")); return { msg: "Item stopped." }; }
    const kind = str(form, "kind") as EmployeeItemKind;
    if (!["EARNING", "DEDUCTION", "LOAN"].includes(kind)) throw new UserError("Choose the item type.");
    if (str(form, "disburseFromBankId") && !ctx.permissions.has("treasury.manage")) throw new UserError("Paying out a loan needs the treasury permission.");
    await saveEmployeeItem(actorOf(ctx), {
      employeeId, kind, description: str(form, "description"), amount: str(form, "amount"), principal: str(form, "principal"),
      taxable: form.get("taxable") === "on", pensionable: form.get("pensionable") === "on", accountId: str(form, "accountId") || undefined,
      startPeriod: str(form, "startPeriod"), endPeriod: str(form, "endPeriod") || undefined,
      disburseFromBankId: str(form, "disburseFromBankId") || undefined, disburseDate: str(form, "disburseDate") || undefined,
    });
    return { msg: kind === "LOAN" ? "Loan recorded." : "Pay item added." };
  });
}

export async function adjustmentAction(form: FormData) {
  const runId = str(form, "runId");
  await run(`/app/payroll/runs/${runId}`, async () => {
    const ctx = await requireTenantWrite("payroll.manage", "payroll");
    if (str(form, "intent") === "remove") { await removeAdjustment(actorOf(ctx), str(form, "id")); return { msg: "Adjustment removed and the run recalculated." }; }
    await addAdjustment(actorOf(ctx), runId, { employeeId: str(form, "employeeId"), kind: str(form, "kind"), description: str(form, "description"), amount: str(form, "amount"), taxable: form.get("taxable") === "on", pensionable: form.get("pensionable") === "on" });
    return { msg: "Adjustment added and the run recalculated." };
  });
}

export async function emailPayslipsAction(form: FormData) {
  const runId = str(form, "runId");
  await run(`/app/payroll/runs/${runId}`, async () => {
    const ctx = await requireTenantWrite("payroll.manage", "payroll");
    const r = await db.payRun.findFirst({ where: { id: runId, tenantId: ctx.tenant.id } });
    if (!r || r.status !== "POSTED") throw new UserError("Payslips are emailed once the pay run is posted.");
    const slips = await loadPayslips(ctx.tenant.id, runId);
    const meta = reportMeta(ctx);
    let sent = 0, skipped = 0;
    for (const s of slips) {
      if (!s.employee.email) { skipped++; continue; }
      const pdf = await toPdf(payslipTable(s, ctx.tenant.baseCurrency), meta);
      await sendMail({
        tenantId: ctx.tenant.id, userId: ctx.user.id, to: s.employee.email, subject: `Payslip ${r.period} · ${ctx.tenant.legalName || ctx.tenant.name}`,
        text: `Dear ${s.employee.name},\n\nYour payslip for ${r.period} is attached.\n\nPayroll`, entityType: "Payslip", entityId: s.id,
        attachments: [{ filename: `payslip-${r.period}-${s.employee.staffNo}.pdf`, content: pdf, contentType: "application/pdf" }],
      });
      await db.payslip.update({ where: { id: s.id }, data: { emailedAt: new Date() } });
      sent++;
    }
    await auditTenant({ ...actorOf(ctx), action: "payslips.email", entityType: "PayRun", entityId: runId, details: { sent, skipped } });
    return { msg: `${sent} payslip(s) emailed${skipped ? `; ${skipped} employee(s) have no email address` : ""}.` };
  });
}

// ─────────────────────────── Treasury registers and FX ───────────────────────────

export async function createFacilityAction(form: FormData) {
  await run("/app/treasury/registers", async () => {
    const ctx = await requireTenantWrite("treasury.manage", "banking");
    const kind = str(form, "kind") === "BORROWING" ? "BORROWING" : "INVESTMENT";
    const id = await createFacility(actorOf(ctx), {
      kind: kind as FacilityKind, reference: str(form, "reference"), counterparty: str(form, "counterparty"), instrument: str(form, "instrument"),
      principal: str(form, "principal"), ratePercent: str(form, "rate"), dayBasis: str(form, "dayBasis"), startDate: str(form, "startDate"), maturityDate: str(form, "maturityDate"),
      bankAccountId: str(form, "bankAccountId"), principalAccountId: str(form, "principalAccountId"), interestAccountId: str(form, "interestAccountId") || undefined, accruedAccountId: str(form, "accruedAccountId"),
    });
    return { to: `/app/treasury/registers/${id}`, msg: kind === "INVESTMENT" ? "Investment placed and posted." : "Borrowing drawn down and posted." };
  });
}

export async function facilityAction(form: FormData) {
  const id = str(form, "id");
  await run(id ? `/app/treasury/registers/${id}` : "/app/treasury/registers", async () => {
    const ctx = await requireTenantWrite("treasury.manage", "banking");
    const intent = str(form, "intent");
    if (intent === "accrueAll") return { msg: `Interest accrued on ${await accrueAll(actorOf(ctx), str(form, "date"))} facility(ies).` };
    if (intent === "accrue") return { msg: await accrueInterest(actorOf(ctx), id, str(form, "date")) };
    return { msg: await settleFacility(actorOf(ctx), id, { date: str(form, "date"), principal: str(form, "principal") }) };
  });
}

export async function fxAction(form: FormData) {
  await run("/app/treasury/fx", async () => {
    const ctx = await requireTenantWrite("treasury.manage", "banking");
    const intent = str(form, "intent");
    if (intent === "rate") { await saveRate(actorOf(ctx), { currency: str(form, "currency"), date: str(form, "date"), rate: str(form, "rate") }); return { msg: "Rate saved." }; }
    if (intent === "currency") { await setAccountCurrency(actorOf(ctx), str(form, "accountId"), str(form, "currency") || null); return { msg: "Account currency saved." }; }
    const ids = form.getAll("accountId").map(String);
    const msg = await postRevaluation(actorOf(ctx), str(form, "date"), ids.map((id) => ({ accountId: id, foreign: str(form, `foreign_${id}`) })));
    return { msg };
  });
}

// ─────────────────────────── Webhooks ───────────────────────────

export async function createWebhookAction(_prev: { secret?: string; error?: string } | undefined, form: FormData): Promise<{ secret?: string; error?: string }> {
  try {
    const ctx = await requireTenantWrite("integrations.manage", "integrations");
    const secret = await createWebhook(actorOf(ctx), { name: str(form, "name"), url: str(form, "url"), events: form.getAll("events").map(String) });
    revalidatePath("/app/integrations");
    return { secret };
  } catch (e) { return { error: messageFor(e) }; }
}

export async function webhookAction(form: FormData) {
  await run("/app/integrations", async () => {
    const ctx = await requireTenantWrite("integrations.manage", "integrations");
    const intent = str(form, "intent");
    if (intent === "toggle") { await setWebhookActive(actorOf(ctx), str(form, "id"), str(form, "active") === "true"); return { msg: "Endpoint updated." }; }
    if (intent === "retry") { await retryDelivery(actorOf(ctx), str(form, "id")); }
    const r = await deliverPending({ tenantId: ctx.tenant.id, limit: 50 });
    return { msg: `Deliveries sent: ${r.sent}, failed: ${r.failed}.` };
  });
}

// ─────────────────────────── Consolidation ───────────────────────────

export async function createGroupAction(form: FormData) {
  await run("/app/consolidation", async () => {
    const ctx = await requireTenantWrite("consolidation.manage", "consolidation");
    const id = await createGroup(actorOf(ctx), { name: str(form, "name"), currency: str(form, "currency") || ctx.tenant.baseCurrency, eliminationCodes: str(form, "eliminationCodes") });
    return { to: `/app/consolidation/${id}`, msg: "Group created. Invite the subsidiaries next." };
  });
}

export async function groupAction(form: FormData) {
  const id = str(form, "groupId");
  await run(`/app/consolidation/${id}`, async () => {
    const ctx = await requireTenantWrite("consolidation.manage", "consolidation");
    const a = actorOf(ctx);
    switch (str(form, "intent")) {
      case "invite": await inviteMember(a, id, str(form, "slug"), str(form, "ownership") || "100"); return { msg: "Invitation sent. The subsidiary's administrator accepts it under Group consolidation." };
      case "remove": await removeMember(a, str(form, "memberId")); return { msg: "Member removed." };
      case "eliminations": await updateEliminations(a, id, str(form, "eliminationCodes")); return { msg: "Elimination codes saved." };
      case "adjustment": await addGroupAdjustment(a, id, { date: str(form, "date"), description: str(form, "description"), lines: str(form, "lines") }); return { msg: "Group adjustment added." };
      case "deleteAdjustment": await deleteGroupAdjustment(a, str(form, "adjustmentId")); return { msg: "Adjustment deleted." };
      default: throw new UserError("Unknown action.");
    }
  });
}

export async function membershipAction(form: FormData) {
  await run("/app/consolidation", async () => {
    const ctx = await requireTenantWrite("settings.manage");
    const decision = str(form, "decision") as "ACCEPT" | "DECLINE" | "LEAVE";
    if (!["ACCEPT", "DECLINE", "LEAVE"].includes(decision)) throw new UserError("Unknown decision.");
    await decideMembership(actorOf(ctx), str(form, "memberId"), decision);
    return { msg: decision === "ACCEPT" ? "Your company has joined the group. The parent can now include your balances in its consolidated reports." : decision === "DECLINE" ? "Invitation declined." : "Your company has left the group." };
  });
}

