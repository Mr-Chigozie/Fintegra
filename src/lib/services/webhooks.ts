/**
 * Outbound webhooks (outbox pattern). Business changes write delivery rows in
 * the same transaction, so a notification exists if and only if the change
 * committed. A dispatcher sends them afterwards, signed with HMAC-SHA256,
 * retrying with backoff.
 *
 * Receivers verify:  X-EFM-Signature: t=<unix>,v1=hex(HMAC_SHA256(secret, `${t}.${body}`))
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { db, type Tx } from "../db";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import type { Actor } from "./ledger";

export const WEBHOOK_EVENTS = {
  "journal.posted": "Any journal posted to the ledger",
  "document.posted": "Invoice or bill posted",
  "document.cancelled": "Posted invoice or bill cancelled",
  "settlement.posted": "Receipt or payment posted",
  "settlement.cancelled": "Receipt or payment cancelled",
  "payrun.posted": "Pay run posted",
  "budget.approved": "Budget approved",
  "tax.remitted": "Tax remittance posted",
  "facility.transaction": "Investment or borrowing transaction posted",
  "bank.feed.received": "Bank feed lines received",
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;

const MAX_ATTEMPTS = 8;

export async function emitEvent(tx: Tx | typeof db, tenantId: string, event: WebhookEvent, data: Record<string, unknown>) {
  const endpoints = await tx.webhookEndpoint.findMany({ where: { tenantId, active: true, OR: [{ events: { has: event } }, { events: { has: "*" } }] }, select: { id: true } });
  if (!endpoints.length) return;
  const payload = JSON.parse(JSON.stringify({ event, occurredAt: new Date().toISOString(), data }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  await tx.webhookDelivery.createMany({ data: endpoints.map((e) => ({ tenantId, endpointId: e.id, event, payload })) });
}

function privateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const x = ip.toLowerCase();
    if (x.startsWith("::ffff:")) return privateAddress(x.slice(7));
    return x === "::1" || x === "::" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe80");
  }
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

const allowPrivate = () => process.env.NODE_ENV !== "production" || process.env.WEBHOOK_ALLOW_PRIVATE === "true";

export function validateWebhookUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UserError("Enter a valid URL."); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && allowPrivate())) throw new UserError("Webhook URLs must use https.");
  if (u.username || u.password) throw new UserError("Do not put credentials in the URL; verify the signature instead.");
  return u;
}

async function assertPublicHost(u: URL) {
  if (allowPrivate()) return;
  const addrs = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true });
  if (addrs.some((a) => privateAddress(a.address))) throw new Error("The webhook host resolves to a private network address.");
}

export async function createWebhook(actor: Actor, input: { name: string; url: string; events: string[] }): Promise<string> {
  if (!input.name.trim()) throw new UserError("Name the endpoint after the receiving system.");
  const u = validateWebhookUrl(input.url.trim());
  const events = input.events.filter((e) => e === "*" || e in WEBHOOK_EVENTS);
  if (!events.length) throw new UserError("Choose at least one event.");
  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  const w = await db.webhookEndpoint.create({ data: { tenantId: actor.tenantId, name: input.name.trim(), url: u.toString(), secret, events } });
  await auditTenant({ ...actor, action: "webhook.create", entityType: "WebhookEndpoint", entityId: w.id, details: { name: w.name, url: w.url, events } });
  return secret;
}

export async function setWebhookActive(actor: Actor, id: string, active: boolean) {
  const w = await db.webhookEndpoint.findFirst({ where: { id, tenantId: actor.tenantId } });
  if (!w) throw new UserError("Endpoint not found.");
  await db.webhookEndpoint.update({ where: { id }, data: { active } });
  await auditTenant({ ...actor, action: active ? "webhook.enable" : "webhook.disable", entityType: "WebhookEndpoint", entityId: id });
}

export async function retryDelivery(actor: Actor, id: string) {
  const d = await db.webhookDelivery.findFirst({ where: { id, tenantId: actor.tenantId } });
  if (!d) throw new UserError("Delivery not found.");
  await db.webhookDelivery.update({ where: { id }, data: { status: "PENDING", nextAttemptAt: new Date(), attempts: 0 } });
}

export function sign(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** Reference implementation of the receiver check (also used in tests). */
export function verifySignature(secret: string, body: string, header: string, toleranceSec = 300): boolean {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > toleranceSec) return false;
  const expected = Buffer.from(sign(secret, body, Number(m[1])).split("v1=")[1], "hex");
  return timingSafeEqual(expected, Buffer.from(m[2], "hex"));
}

/** Send due deliveries. Safe to run concurrently: each row is claimed before sending. */
export async function deliverPending(opts: { limit?: number; tenantId?: string } = {}): Promise<{ sent: number; failed: number }> {
  const due = await db.webhookDelivery.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: new Date() }, ...(opts.tenantId ? { tenantId: opts.tenantId } : {}) },
    include: { endpoint: true }, orderBy: { createdAt: "asc" }, take: opts.limit ?? 25,
  });
  let sent = 0, failed = 0;
  for (const d of due) {
    // Claim: push the next attempt out so a parallel dispatcher skips it
    const claimed = await db.webhookDelivery.updateMany({ where: { id: d.id, status: "PENDING", attempts: d.attempts }, data: { attempts: d.attempts + 1, nextAttemptAt: new Date(Date.now() + 5 * 60_000) } });
    if (!claimed.count) continue;
    const body = JSON.stringify({ id: d.id, ...(d.payload as object) });
    let code: number | null = null, error: string | null = null;
    try {
      if (!d.endpoint.active) throw new Error("Endpoint disabled.");
      const u = validateWebhookUrl(d.endpoint.url);
      await assertPublicHost(u);
      const res = await fetch(u, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
        headers: { "Content-Type": "application/json", "User-Agent": "EFM-Webhooks/1.0", "X-EFM-Event": d.event, "X-EFM-Delivery": d.id, "X-EFM-Signature": sign(d.endpoint.secret, body) },
        body,
      });
      code = res.status;
      if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`;
    } catch (e) { error = (e as Error).message?.slice(0, 300) || "Delivery failed"; }
    const attempts = d.attempts + 1;
    if (!error) {
      sent++;
      await db.webhookDelivery.update({ where: { id: d.id }, data: { status: "DELIVERED", responseCode: code, lastError: null, deliveredAt: new Date() } });
    } else {
      failed++;
      const give = attempts >= MAX_ATTEMPTS;
      await db.webhookDelivery.update({
        where: { id: d.id },
        data: { status: give ? "FAILED" : "PENDING", responseCode: code, lastError: error, nextAttemptAt: new Date(Date.now() + Math.min(2 ** attempts, 720) * 60_000) },
      });
    }
  }
  return { sent, failed };
}
