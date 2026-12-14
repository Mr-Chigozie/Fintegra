/**
 * Integration with other enterprise modules (procurement, stores, HR/payroll,
 * power billing, projects). External systems never write ledger tables: they
 * call the API with a stable externalRef, and the engine validates, maps and
 * posts through the central ledger. Replays of an externalRef return the
 * original outcome (idempotent).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { toDecimalString, toMinor, type Minor } from "../accounting/money";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { parseDate, postSourceJournal, type Actor } from "./ledger";
import { saveDocument } from "./subledger";

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export async function createApiKey(actor: Actor, name: string): Promise<string> {
  if (!name.trim()) throw new UserError("Name the key after the system that will use it.");
  const key = `efm_${randomBytes(24).toString("base64url")}`;
  const k = await db.apiKey.create({ data: { tenantId: actor.tenantId, name: name.trim(), prefix: key.slice(0, 10), hash: hashKey(key), createdById: actor.userId } });
  await auditTenant({ ...actor, action: "api_key.create", entityType: "ApiKey", entityId: k.id, details: { name: k.name, prefix: k.prefix } });
  return key;
}

export async function revokeApiKey(actor: Actor, id: string) {
  const k = await db.apiKey.findFirst({ where: { id, tenantId: actor.tenantId, revokedAt: null } });
  if (!k) throw new UserError("Key not found.");
  await db.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
  await auditTenant({ ...actor, action: "api_key.revoke", entityType: "ApiKey", entityId: id, details: { name: k.name } });
}

/** Resolve a bearer token to its key and tenant. */
export async function authenticateKey(authorization: string | null) {
  const m = /^Bearer\s+(efm_[A-Za-z0-9_-]+)$/.exec(authorization ?? "");
  if (!m) return null;
  const k = await db.apiKey.findUnique({ where: { hash: hashKey(m[1]) }, include: { tenant: { include: { subscription: { include: { plan: true } } } } } });
  if (!k || k.revokedAt) return null;
  await db.apiKey.update({ where: { id: k.id }, data: { lastUsedAt: new Date() } });
  return k;
}

export async function savePostingRule(actor: Actor, input: { eventCode: string; description: string; debitAccountCode: string; creditAccountCode: string; active: boolean }) {
  const code = input.eventCode.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,60}$/.test(code)) throw new UserError("Event code: 3–60 lowercase letters, digits, dots, dashes or underscores, e.g. power_billing.invoice.");
  const accts = await db.account.findMany({ where: { tenantId: actor.tenantId, code: { in: [input.debitAccountCode, input.creditAccountCode] }, isPostable: true, isActive: true } });
  if (!accts.some((a) => a.code === input.debitAccountCode) || !accts.some((a) => a.code === input.creditAccountCode)) throw new UserError("Both accounts must be active postable account codes.");
  const data = { description: input.description.trim() || code, debitAccountCode: input.debitAccountCode, creditAccountCode: input.creditAccountCode, active: input.active };
  await db.postingRule.upsert({ where: { tenantId_eventCode: { tenantId: actor.tenantId, eventCode: code } }, create: { ...data, tenantId: actor.tenantId, eventCode: code }, update: data });
  await auditTenant({ ...actor, action: "posting_rule.save", entityType: "PostingRule", entityId: code, details: data });
}

// ─────────────────────────── API payloads ───────────────────────────

const money = z.union([z.string(), z.number()]).transform((v, ctx) => {
  try { return toMinor(v); } catch { ctx.addIssue({ code: "custom", message: `Invalid amount ${v}` }); return z.NEVER; }
});
const base = {
  externalRef: z.string().min(1).max(120),
  sourceSystem: z.string().min(1).max(60),
  date: z.string(),
  description: z.string().min(1).max(500),
  reference: z.string().max(120).optional(),
};
export const EventSchema = z.object({ ...base, eventCode: z.string().min(1), amount: money, departmentCode: z.string().optional() });
export const JournalSchema = z.object({
  ...base,
  lines: z.array(z.object({ accountCode: z.string(), debit: money.default(0n), credit: money.default(0n), description: z.string().optional(), departmentCode: z.string().optional() })).min(2),
});
export const DocumentSchema = z.object({
  ...base,
  kind: z.enum(["INVOICE", "BILL"]),
  partyCode: z.string(),
  dueDate: z.string().optional(),
  lines: z.array(z.object({ accountCode: z.string(), description: z.string(), quantity: z.union([z.string(), z.number()]).default("1"), unitPrice: z.union([z.string(), z.number()]), vatPercent: z.number().min(0).max(100).default(0), departmentCode: z.string().optional() })).min(1),
});

type ApiKeyRow = NonNullable<Awaited<ReturnType<typeof authenticateKey>>>;
export interface ApiResult { status: number; body: Record<string, unknown> }

const apiActor = (k: ApiKeyRow): Actor => ({ tenantId: k.tenantId, userId: `api:${k.id}`, userName: `API · ${k.name}` });

async function replay(tenantId: string, externalRef: string): Promise<ApiResult | null> {
  const e = await db.integrationEvent.findUnique({ where: { tenantId_externalRef: { tenantId, externalRef } } });
  if (!e) return null;
  const j = e.journalId ? await db.journalEntry.findUnique({ where: { id: e.journalId } }) : null;
  return { status: 200, body: { replay: true, status: j?.status === "POSTED" ? "POSTED" : e.status, journalNumber: j?.number, journalId: e.journalId, documentId: (e.payload as { documentId?: string })?.documentId } };
}

async function logRejected(k: ApiKeyRow, externalRef: string, sourceSystem: string, payload: unknown, error: string) {
  // Rejections are logged under a unique suffix so the caller can retry with the same externalRef
  await db.integrationEvent.create({
    data: { tenantId: k.tenantId, apiKeyId: k.id, sourceSystem, externalRef: `${externalRef}#rejected-${randomUUID()}`, payload: payload as never, status: "REJECTED", error },
  });
}

async function deptIds(tenantId: string, codes: (string | undefined)[]) {
  const want = [...new Set(codes.filter(Boolean) as string[])];
  const rows = await db.department.findMany({ where: { tenantId, code: { in: want.map((c) => c.toUpperCase()) } } });
  const map = new Map(rows.map((d) => [d.code, d.id]));
  for (const c of want) if (!map.has(c.toUpperCase())) throw new UserError(`Unknown department code ${c}.`);
  return (c?: string) => (c ? map.get(c.toUpperCase()) ?? null : null);
}

/** POST /api/v1/events and /api/v1/journals */
export async function postFromApi(k: ApiKeyRow, kind: "event" | "journal", raw: unknown): Promise<ApiResult> {
  const parsed = (kind === "event" ? EventSchema : JournalSchema).safeParse(raw);
  if (!parsed.success) return { status: 400, body: { error: "Invalid payload", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) } };
  const p = parsed.data;
  const prior = await replay(k.tenantId, p.externalRef);
  if (prior) return prior;
  const actor = apiActor(k);
  try {
    const date = parseDate(p.date);
    let lines: { accountId: string; debit: Minor; credit: Minor; description?: string; departmentId?: string | null }[];
    let eventCode: string | null = null;
    if ("eventCode" in p) {
      eventCode = p.eventCode.toLowerCase();
      const rule = await db.postingRule.findUnique({ where: { tenantId_eventCode: { tenantId: k.tenantId, eventCode } } });
      if (!rule || !rule.active) throw new UserError(`No active transaction rule for event ${eventCode}. Define it under Integrations.`);
      if (p.amount <= 0n) throw new UserError("Amount must be greater than zero.");
      const accts = await db.account.findMany({ where: { tenantId: k.tenantId, code: { in: [rule.debitAccountCode, rule.creditAccountCode] } } });
      const id = (code: string) => accts.find((a) => a.code === code)?.id ?? "";
      const dept = (await deptIds(k.tenantId, [p.departmentCode]))(p.departmentCode);
      lines = [
        { accountId: id(rule.debitAccountCode), debit: p.amount, credit: 0n, description: p.description, departmentId: dept },
        { accountId: id(rule.creditAccountCode), debit: 0n, credit: p.amount, description: p.description, departmentId: dept },
      ];
    } else {
      const accts = await db.account.findMany({ where: { tenantId: k.tenantId, code: { in: p.lines.map((l) => l.accountCode) } } });
      const byCode = new Map(accts.map((a) => [a.code, a.id]));
      const dept = await deptIds(k.tenantId, p.lines.map((l) => l.departmentCode));
      lines = p.lines.map((l, i) => {
        const id = byCode.get(l.accountCode);
        if (!id) throw new UserError(`Line ${i + 1}: unknown account code ${l.accountCode}.`);
        return { accountId: id, debit: l.debit, credit: l.credit, description: l.description, departmentId: dept(l.departmentCode) };
      });
    }
    const result = await db.$transaction(async (tx) => {
      const j = await postSourceJournal(tx, actor, {
        date, description: `[${p.sourceSystem}] ${p.description}`, source: "INTEGRATION", reference: p.reference, externalRef: `api:${p.externalRef}`, lines,
      }, k.tenant.requireApproval ? "submit" : "post");
      await tx.integrationEvent.create({
        data: { tenantId: k.tenantId, apiKeyId: k.id, sourceSystem: p.sourceSystem, externalRef: p.externalRef, eventCode, payload: raw as never, status: j.status, journalId: j.id },
      });
      return j;
    }, { timeout: 20_000 });
    return { status: 201, body: { replay: false, status: result.status, journalId: result.id, journalNumber: result.number } };
  } catch (e) {
    // A concurrent request with the same externalRef won the race: return its outcome
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return (await replay(k.tenantId, p.externalRef)) ?? { status: 409, body: { error: "Duplicate externalRef in progress. Retry shortly." } };
    const msg = e instanceof UserError ? e.message : /LEDGER_RULE: ([^\n"]+)/.exec(String((e as Error)?.message))?.[1];
    if (!msg) { console.error(e); return { status: 500, body: { error: "Internal error" } }; }
    await logRejected(k, p.externalRef, p.sourceSystem, raw, msg);
    return { status: 422, body: { error: msg } };
  }
}

/** POST /api/v1/documents: an invoice (e.g. power billing) or a bill (e.g. procurement) as a draft for review. */
export async function documentFromApi(k: ApiKeyRow, raw: unknown): Promise<ApiResult> {
  const parsed = DocumentSchema.safeParse(raw);
  if (!parsed.success) return { status: 400, body: { error: "Invalid payload", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) } };
  const p = parsed.data;
  const prior = await replay(k.tenantId, p.externalRef);
  if (prior) return prior;
  try {
    const party = await db.party.findFirst({ where: { tenantId: k.tenantId, kind: p.kind === "INVOICE" ? "CUSTOMER" : "SUPPLIER", code: p.partyCode.toUpperCase() } });
    if (!party) throw new UserError(`Unknown ${p.kind === "INVOICE" ? "customer" : "supplier"} code ${p.partyCode}.`);
    const accts = await db.account.findMany({ where: { tenantId: k.tenantId, code: { in: p.lines.map((l) => l.accountCode) } } });
    const byCode = new Map(accts.map((a) => [a.code, a.id]));
    const dept = await deptIds(k.tenantId, p.lines.map((l) => l.departmentCode));
    const id = await saveDocument(apiActor(k), p.kind, {
      partyId: party.id, date: p.date, dueDate: p.dueDate, reference: p.reference, description: `[${p.sourceSystem}] ${p.description}`, externalRef: `api:${p.externalRef}`,
      lines: p.lines.map((l, i) => {
        const a = byCode.get(l.accountCode);
        if (!a) throw new UserError(`Line ${i + 1}: unknown account code ${l.accountCode}.`);
        return { accountId: a, description: l.description, quantity: String(l.quantity), unitPrice: String(l.unitPrice), taxRateBp: Math.round(l.vatPercent * 100), departmentId: dept(l.departmentCode) };
      }),
    });
    await db.integrationEvent.create({ data: { tenantId: k.tenantId, apiKeyId: k.id, sourceSystem: p.sourceSystem, externalRef: p.externalRef, eventCode: `document.${p.kind.toLowerCase()}`, payload: { ...(raw as object), documentId: id } as never, status: "DRAFT" } });
    return { status: 201, body: { replay: false, status: "DRAFT", documentId: id } };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return (await replay(k.tenantId, p.externalRef)) ?? { status: 409, body: { error: "Duplicate externalRef in progress. Retry shortly." } };
    const msg = e instanceof UserError ? e.message : null;
    if (!msg) { console.error(e); return { status: 500, body: { error: "Internal error" } }; }
    await logRejected(k, p.externalRef, p.sourceSystem, raw, msg);
    return { status: 422, body: { error: msg } };
  }
}

// ─────────────────────────── Bank feeds ───────────────────────────

export const BankFeedSchema = z.object({
  /** Bank account number as recorded under Treasury, or the bank account id */
  account: z.string().min(1),
  lines: z.array(z.object({
    id: z.string().min(1).max(120),
    date: z.string(),
    description: z.string().max(500).default("-"),
    reference: z.string().max(120).optional(),
    amount: money,
  })).min(1).max(5000),
  autoReconcile: z.boolean().default(true),
});

/**
 * POST /api/v1/bank-feed: statement lines pushed by a bank or aggregator.
 * Each line's id is stored, so re-sent lines are ignored (idempotent).
 */
export async function bankFeedFromApi(k: ApiKeyRow, raw: unknown): Promise<ApiResult> {
  const parsed = BankFeedSchema.safeParse(raw);
  if (!parsed.success) return { status: 400, body: { error: "Invalid payload", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) } };
  const p = parsed.data;
  const bank = await db.bankAccount.findFirst({ where: { tenantId: k.tenantId, active: true, OR: [{ id: p.account }, { accountNumber: p.account }] } });
  if (!bank) return { status: 422, body: { error: `No active bank account ${p.account}.` } };
  let rows;
  try {
    rows = p.lines.map((l, i) => {
      if (l.amount === 0n) throw new UserError(`Line ${i + 1}: amount is zero.`);
      return { tenantId: k.tenantId, bankAccountId: bank.id, date: parseDate(l.date), description: l.description || "-", reference: l.reference ?? null, amount: toDecimalString(l.amount), externalId: l.id, importBatch: `feed:${randomUUID()}` };
    });
  } catch (e) {
    if (e instanceof UserError) return { status: 422, body: { error: e.message } };
    throw e;
  }
  const res = await db.bankStatementLine.createMany({ data: rows, skipDuplicates: true });
  const actor = apiActor(k);
  let matched = 0;
  if (p.autoReconcile && res.count) {
    const { autoReconcile } = await import("./treasury");
    matched = await autoReconcile(actor, bank.id);
  }
  await auditTenant({ ...actor, action: "bank_feed.receive", entityType: "BankAccount", entityId: bank.id, details: { received: p.lines.length, added: res.count, matched } });
  if (res.count) {
    const { emitEvent } = await import("./webhooks");
    await emitEvent(db, k.tenantId, "bank.feed.received", { bankAccountId: bank.id, added: res.count, matched });
  }
  return { status: 200, body: { received: p.lines.length, added: res.count, duplicates: p.lines.length - res.count, matched } };
}
