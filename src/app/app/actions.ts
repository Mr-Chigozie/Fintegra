"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { dispatchOutbox } from "@/lib/services/outbox";
import { z } from "zod";
import type { JournalSource, PaymentMethod } from "@prisma/client";
import { db } from "@/lib/db";
import { getTenantContext, requireTenantWrite, type TenantContext } from "@/lib/context";
import { UserError, fail, messageFor } from "@/lib/errors";
import { auditTenant } from "@/lib/audit";
import { hashPassword, validatePasswordStrength } from "@/lib/auth/session";
import { ALL_PERMISSIONS, effectivePermissions, type Permission } from "@/lib/permissions";
import { SUBTYPES_BY_TYPE, type AccountSubtype, type AccountType } from "@/lib/accounting/types";
import {
  deleteDraft, postJournal, rejectJournal, reverseJournal, saveDraft, submitForApproval,
  type Actor, type JournalInput,
} from "@/lib/services/ledger";
import { closeFiscalYear, createNextFiscalYear, createPriorFiscalYear, setPeriodStatus } from "@/lib/services/periods";
import { issueInvoice, submitPayment } from "@/lib/services/billing";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const ok = (path: string, msg: string) => redirect(`${path}${path.includes("?") ? "&" : "?"}ok=${encodeURIComponent(msg)}`);
const actor = (ctx: TenantContext): Actor => ({ tenantId: ctx.tenant.id, userId: ctx.user.id, userName: ctx.user.name });
const audit = (ctx: TenantContext, action: string, entityType?: string, entityId?: string, details?: Record<string, unknown>) =>
  auditTenant({ ...actor(ctx), action, entityType, entityId, details: details as never });

// ─────────────────────────── Journals ───────────────────────────

/** Used with useActionState from the journal form. */
export async function saveJournalAction(_prev: { error?: string } | undefined, form: FormData): Promise<{ error?: string }> {
  let target = "";
  try {
    const ctx = await requireTenantWrite("journal.create");
    const id = str(form, "id") || undefined;
    const input: JournalInput = {
      date: str(form, "date"),
      reference: str(form, "reference"),
      description: str(form, "description"),
      source: (str(form, "source") || "MANUAL") as JournalSource,
      lines: JSON.parse(String(form.get("lines") ?? "[]")),
    };
    if (!ctx.modules.has("dimensions")) input.lines = input.lines.map((l) => ({ ...l, branchId: "", departmentId: "", costCentreId: "" }));
    const journalId = await saveDraft(actor(ctx), input, id);
    const intent = str(form, "intent");
    let msg = "Draft saved.";
    if (intent === "post") {
      if (ctx.tenant.requireApproval) {
        await submitForApproval(actor(ctx), journalId);
        msg = "Submitted for approval.";
      } else {
        if (!ctx.permissions.has("journal.post")) throw new UserError("Draft saved, but you do not have permission to post. Ask an accountant to post it.");
        msg = `Posted as ${await postJournal(actor(ctx), journalId)}.`;
      }
    }
    target = `/app/journals/${journalId}?ok=${encodeURIComponent(msg)}`;
  } catch (e) {
    return { error: messageFor(e) };
  }
  after(() => dispatchOutbox());
  redirect(target);
}

export async function journalWorkflowAction(form: FormData) {
  const id = str(form, "id");
  const intent = str(form, "intent");
  const back = `/app/journals/${id}`;
  let msg = "";
  let dest = back;
  after(() => dispatchOutbox());
  try {
    if (intent === "submit") {
      const ctx = await requireTenantWrite("journal.create");
      await submitForApproval(actor(ctx), id);
      msg = "Submitted for approval.";
    } else if (intent === "approve") {
      const ctx = await requireTenantWrite("journal.approve");
      msg = `Approved and posted as ${await postJournal(actor(ctx), id, { approve: true })}.`;
    } else if (intent === "reject") {
      const ctx = await requireTenantWrite("journal.approve");
      await rejectJournal(actor(ctx), id, str(form, "reason"));
      msg = "Returned to draft.";
    } else if (intent === "post") {
      const ctx = await requireTenantWrite("journal.post");
      msg = `Posted as ${await postJournal(actor(ctx), id)}.`;
    } else if (intent === "reverse") {
      const ctx = await requireTenantWrite("journal.reverse");
      const revId = await reverseJournal(actor(ctx), id, str(form, "date"), str(form, "reason"));
      msg = "Reversal posted.";
      dest = `/app/journals/${revId}`;
    } else if (intent === "delete") {
      const ctx = await requireTenantWrite("journal.create");
      await deleteDraft(actor(ctx), id);
      msg = "Draft deleted.";
      dest = "/app/journals";
    } else throw new UserError("Unknown action.");
  } catch (e) {
    fail(back, e);
  }
  revalidatePath("/app");
  ok(dest, msg);
}

// ─────────────────────────── Chart of accounts ───────────────────────────

const AccountSchema = z.object({
  code: z.string().regex(/^[0-9A-Za-z.-]{2,20}$/, "Account code: 2–20 letters, digits, dots or hyphens."),
  name: z.string().min(2, "Enter the account name.").max(120),
  type: z.enum(["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"]),
  subtype: z.string(),
  description: z.string().max(500).optional(),
});

export async function saveAccountAction(form: FormData) {
  const id = str(form, "id");
  const back = id ? `/app/accounts/${id}` : "/app/accounts";
  try {
    const ctx = await requireTenantWrite("accounts.manage");
    const v = AccountSchema.parse(Object.fromEntries(form));
    if (!SUBTYPES_BY_TYPE[v.type as AccountType].includes(v.subtype as AccountSubtype)) throw new UserError("That classification does not match the account type.");
    const data = {
      code: v.code, name: v.name, type: v.type, subtype: v.subtype as AccountSubtype, description: v.description || null,
      isPostable: form.get("isPostable") === "on", isActive: form.get("isActive") === "on" || !id,
    };
    if (id) {
      const existing = await db.account.findFirst({ where: { id, tenantId: ctx.tenant.id } });
      if (!existing) throw new UserError("Account not found.");
      const used = await db.journalLine.count({ where: { tenantId: ctx.tenant.id, accountId: id } });
      if (used && (existing.type !== data.type)) throw new UserError("The type of an account with postings cannot be changed.");
      if (existing.isSystem && (!data.isActive || data.code !== existing.code)) throw new UserError("System accounts cannot be deactivated or renumbered.");
      await db.account.update({ where: { id }, data });
      await audit(ctx, "account.update", "Account", id, { before: { code: existing.code, name: existing.name, type: existing.type, subtype: existing.subtype, isActive: existing.isActive }, after: data });
    } else {
      const a = await db.account.create({ data: { ...data, tenantId: ctx.tenant.id } });
      await audit(ctx, "account.create", "Account", a.id, data);
    }
  } catch (e) {
    if (e instanceof z.ZodError) fail(back, new UserError(e.issues[0].message));
    fail(back, e);
  }
  ok("/app/accounts", "Account saved.");
}

// ─────────────────────────── Periods ───────────────────────────

export async function periodAction(form: FormData) {
  const intent = str(form, "intent");
  let msg = "";
  try {
    const ctx = await requireTenantWrite("periods.manage");
    if (intent === "lock" || intent === "unlock") {
      await setPeriodStatus(actor(ctx), str(form, "id"), intent === "lock" ? "LOCKED" : "OPEN");
      msg = intent === "lock" ? "Period locked." : "Period reopened.";
    } else if (intent === "next-year") {
      msg = `${(await createNextFiscalYear(actor(ctx))).name} created.`;
    } else if (intent === "prior-year") {
      msg = `${(await createPriorFiscalYear(actor(ctx))).name} created.`;
    } else if (intent === "close-year") {
      await closeFiscalYear(actor(ctx), str(form, "id"));
      msg = "Year closed. Profit or loss has been transferred to retained earnings.";
    } else throw new UserError("Unknown action.");
  } catch (e) {
    fail("/app/periods", e);
  }
  ok("/app/periods", msg);
}

// ─────────────────────────── Company settings ───────────────────────────

export async function saveCompanyAction(form: FormData) {
  try {
    const ctx = await requireTenantWrite("settings.manage");
    const fyStartMonth = Number(str(form, "fyStartMonth"));
    if (!(fyStartMonth >= 1 && fyStartMonth <= 12)) throw new UserError("Invalid financial year start.");
    const hasJournals = await db.journalEntry.count({ where: { tenantId: ctx.tenant.id } });
    if (hasJournals && (fyStartMonth !== ctx.tenant.fyStartMonth || str(form, "baseCurrency") !== ctx.tenant.baseCurrency)) {
      throw new UserError("Financial year start and reporting currency cannot change once journals exist.");
    }
    const prefix = str(form, "journalPrefix").toUpperCase();
    if (!/^[A-Z]{1,6}$/.test(prefix)) throw new UserError("Journal prefix: 1–6 letters.");
    const data = {
      name: str(form, "name") || ctx.tenant.name, legalName: str(form, "legalName") || null,
      rcNumber: str(form, "rcNumber") || null, tin: str(form, "tin") || null,
      email: str(form, "email") || null, phone: str(form, "phone") || null, address: str(form, "address") || null,
      businessType: str(form, "businessType") || "GENERAL",
      reportingFramework: str(form, "reportingFramework") === "IFRS" ? "IFRS" as const : "IFRS_FOR_SMES" as const,
      baseCurrency: str(form, "baseCurrency") || "NGN", fyStartMonth,
      journalPrefix: prefix, invoicePrefix: str(form, "invoicePrefix").toUpperCase() || "INV",
      invoiceFooter: str(form, "invoiceFooter") || null, reportHeader: str(form, "reportHeader") || null, reportFooter: str(form, "reportFooter") || null,
      logoUrl: ctx.modules.has("white_label") ? (str(form, "logoUrl") || null) : ctx.tenant.logoUrl,
      requireApproval: ctx.modules.has("approvals") ? form.get("requireApproval") === "on" : false,
    };
    if (data.logoUrl && !/^https:\/\//.test(data.logoUrl)) throw new UserError("Logo URL must start with https://");
    await db.tenant.update({ where: { id: ctx.tenant.id }, data });
    await audit(ctx, "company.update", "Tenant", ctx.tenant.id, data);
  } catch (e) {
    fail("/app/settings", e);
  }
  ok("/app/settings", "Company settings saved.");
}

export async function saveDimensionAction(form: FormData) {
  const kind = str(form, "kind");
  try {
    const ctx = await requireTenantWrite("settings.manage", "dimensions");
    const code = str(form, "code").toUpperCase();
    const name = str(form, "name");
    if (!/^[A-Z0-9-]{1,12}$/.test(code) || !name) throw new UserError("Enter a code (up to 12 letters/digits) and a name.");
    const data = { tenantId: ctx.tenant.id, code, name };
    if (kind === "branch") {
      const limit = ctx.maxBranches;
      if (limit !== null && (await db.branch.count({ where: { tenantId: ctx.tenant.id, active: true } })) >= limit) {
        throw new UserError(`Your plan allows ${limit} branch(es). Upgrade to add more.`);
      }
      await db.branch.create({ data });
    } else if (kind === "department") {
      const parentId = str(form, "parentId");
      if (parentId && !(await db.department.findFirst({ where: { id: parentId, tenantId: ctx.tenant.id } }))) throw new UserError("Invalid parent department.");
      await db.department.create({ data: { ...data, parentId: parentId || null } });
    }
    else if (kind === "costCentre") await db.costCentre.create({ data });
    else throw new UserError("Unknown dimension.");
    await audit(ctx, `dimension.${kind}.create`, kind, code, { name });
  } catch (e) {
    fail("/app/settings", e);
  }
  ok("/app/settings", "Saved.");
}

// ─────────────────────────── Users & roles ───────────────────────────

export async function saveUserAction(form: FormData) {
  const id = str(form, "id");
  try {
    const ctx = await requireTenantWrite("users.manage");
    const role = await db.role.findFirst({ where: { id: str(form, "roleId"), tenantId: ctx.tenant.id } });
    if (!role) throw new UserError("Select a role.");
    if (id) {
      const u = await db.user.findFirst({ where: { id, tenantId: ctx.tenant.id } });
      if (!u) throw new UserError("User not found.");
      const active = form.get("active") === "on";
      if (u.id === ctx.user.id && (!active || !effectivePermissions(role).includes("users.manage"))) {
        throw new UserError("You cannot deactivate yourself or remove your own user-management access.");
      }
      if (active && !u.active && ctx.maxUsers !== null && (await db.user.count({ where: { tenantId: ctx.tenant.id, active: true } })) >= ctx.maxUsers) {
        throw new UserError(`Your plan allows ${ctx.maxUsers} active users. Upgrade to add more.`);
      }
      await db.user.update({ where: { id }, data: { roleId: role.id, active, name: str(form, "name") || u.name } });
      await audit(ctx, "user.update", "User", id, { email: u.email, role: role.name, active });
    } else {
      if (ctx.maxUsers !== null && (await db.user.count({ where: { tenantId: ctx.tenant.id, active: true } })) >= ctx.maxUsers) {
        throw new UserError(`Your plan allows ${ctx.maxUsers} active users. Upgrade to add more.`);
      }
      const email = str(form, "email").toLowerCase();
      if (!z.string().email().safeParse(email).success) throw new UserError("Enter a valid email.");
      const pw = String(form.get("password") ?? "");
      const pwErr = validatePasswordStrength(pw);
      if (pwErr) throw new UserError(pwErr);
      const u = await db.user.create({ data: { tenantId: ctx.tenant.id, email, name: str(form, "name"), roleId: role.id, passwordHash: await hashPassword(pw) } });
      await audit(ctx, "user.create", "User", u.id, { email, role: role.name });
    }
  } catch (e) {
    fail("/app/users", e);
  }
  ok("/app/users", "User saved.");
}

export async function saveRoleAction(form: FormData) {
  try {
    const ctx = await requireTenantWrite("users.manage");
    const name = str(form, "name");
    if (!name) throw new UserError("Enter a role name.");
    const permissions = ALL_PERMISSIONS.filter((p) => form.get(`perm:${p}`) === "on") as Permission[];
    const id = str(form, "id");
    if (id) {
      const r = await db.role.findFirst({ where: { id, tenantId: ctx.tenant.id } });
      if (!r) throw new UserError("Role not found.");
      if (r.isSystem) throw new UserError("System roles cannot be edited. Create a custom role instead.");
      await db.role.update({ where: { id }, data: { name, permissions } });
      await audit(ctx, "role.update", "Role", id, { name, permissions });
    } else {
      const r = await db.role.create({ data: { tenantId: ctx.tenant.id, name, permissions } });
      await audit(ctx, "role.create", "Role", r.id, { name, permissions });
    }
  } catch (e) {
    fail("/app/users", e);
  }
  ok("/app/users", "Role saved.");
}

/** Copy any role (built-in ones included) into a new custom role that can be edited. */
export async function duplicateRoleAction(form: FormData) {
  try {
    const ctx = await requireTenantWrite("users.manage");
    const src = await db.role.findFirst({ where: { id: str(form, "id"), tenantId: ctx.tenant.id } });
    if (!src) throw new UserError("Role not found.");
    const names = new Set((await db.role.findMany({ where: { tenantId: ctx.tenant.id }, select: { name: true } })).map((r) => r.name));
    let name = `${src.name} (copy)`;
    for (let n = 2; names.has(name); n++) name = `${src.name} (copy ${n})`;
    const permissions = effectivePermissions(src);
    const r = await db.role.create({ data: { tenantId: ctx.tenant.id, name, description: src.description ? `Based on ${src.name}` : null, permissions } });
    await audit(ctx, "role.duplicate", "Role", r.id, { from: src.name, name, permissions });
  } catch (e) {
    fail("/app/users", e);
  }
  ok("/app/users", "Role copied. Rename it and adjust its permissions below.");
}

// ─────────────────────────── Subscription ───────────────────────────

/** Billing actions stay available when read-only so customers can renew. */
async function billingCtx() {
  const ctx = await getTenantContext();
  if (!ctx) redirect("/login");
  if (!ctx.permissions.has("billing.manage")) throw new UserError("You do not have permission to manage billing.");
  return ctx;
}

export async function requestInvoiceAction(form: FormData) {
  try {
    const ctx = await billingCtx();
    const cycle = str(form, "billingCycle");
    await issueInvoice({
      tenantId: ctx.tenant.id, planId: str(form, "planId") || undefined,
      billingCycle: ["MONTHLY", "QUARTERLY", "ANNUAL"].includes(cycle) ? (cycle as "MONTHLY") : undefined,
      by: { kind: "tenant", id: ctx.user.id, name: ctx.user.name },
    });
  } catch (e) {
    fail("/app/subscription", e);
  }
  ok("/app/subscription", "Invoice issued. Pay using the instructions shown, then submit your payment reference.");
}

export async function submitPaymentAction(form: FormData) {
  try {
    const ctx = await billingCtx();
    const method = str(form, "method") as PaymentMethod;
    if (!["BANK_TRANSFER", "PAYSTACK", "FLUTTERWAVE", "CASH", "OTHER"].includes(method)) throw new UserError("Choose a payment method.");
    await submitPayment(ctx.tenant.id, ctx.user, str(form, "invoiceId"), method, str(form, "reference"), str(form, "note"));
  } catch (e) {
    fail("/app/subscription", e);
  }
  ok("/app/subscription", "Payment submitted for verification. Access is extended once it is confirmed.");
}
