/**
 * Multi-company consolidation.
 *
 * A parent company creates a group and invites subsidiaries by company code.
 * A subsidiary joins only when its own administrator accepts, and can leave at
 * any time. The parent then sees aggregated balances only (never documents).
 *
 * Method: member ledgers are combined by account code; members reporting in
 * another currency are translated (assets, liabilities and equity at the
 * closing rate, income and expenses at the average rate, difference to a
 * translation reserve); balances on designated intercompany codes are
 * eliminated, with any unreconciled residual shown separately; the
 * non-controlling interest share of partly owned members' equity is
 * reclassified; and group-level (top-side) adjustments are applied.
 */
import { db } from "../db";
import { toDecimalString, toMinor, type Minor } from "../accounting/money";
import type { AccountSubtype, AccountType, LedgerAccount, NetBalances } from "../accounting/types";
import { validateJournalLines } from "../accounting/journal";
import { applyBp } from "../finance/calc";
import { rateToScaled, translate } from "../finance/treasury";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { loadAccounts, netBalances, dayBefore, parseDate, type Actor } from "./ledger";

const SCALE_ONE = 100_000_000n;

export async function createGroup(actor: Actor, input: { name: string; currency: string; eliminationCodes: string }) {
  if (!input.name.trim()) throw new UserError("Name the group.");
  const currency = input.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new UserError("Use a three-letter currency code.");
  const g = await db.consolidationGroup.create({ data: { tenantId: actor.tenantId, name: input.name.trim(), currency, eliminationCodes: parseCodes(input.eliminationCodes) } });
  await auditTenant({ ...actor, action: "group.create", entityType: "ConsolidationGroup", entityId: g.id, details: { name: g.name } });
  return g.id;
}

const parseCodes = (s: string) => [...new Set(s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];

export async function updateEliminations(actor: Actor, groupId: string, codes: string) {
  const g = await ownedGroup(actor.tenantId, groupId);
  await db.consolidationGroup.update({ where: { id: g.id }, data: { eliminationCodes: parseCodes(codes) } });
  await auditTenant({ ...actor, action: "group.eliminations", entityType: "ConsolidationGroup", entityId: g.id, details: { codes } });
}

export async function ownedGroup(tenantId: string, groupId: string) {
  const g = await db.consolidationGroup.findFirst({ where: { id: groupId, tenantId }, include: { members: { include: { memberTenant: true } }, adjustments: { orderBy: { date: "asc" } } } });
  if (!g) throw new UserError("Group not found.");
  return g;
}

export async function inviteMember(actor: Actor, groupId: string, slug: string, ownershipPercent: string) {
  const g = await ownedGroup(actor.tenantId, groupId);
  const t = await db.tenant.findUnique({ where: { slug: slug.trim().toLowerCase() } });
  if (!t || t.status !== "ACTIVE") throw new UserError("No active company uses that code.");
  if (t.id === actor.tenantId) throw new UserError("The parent is always included; invite subsidiaries only.");
  const pct = Number(ownershipPercent);
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) throw new UserError("Ownership must be more than 0% and at most 100%.");
  const ownershipBp = Math.round(pct * 100);
  const existing = g.members.find((m) => m.memberTenantId === t.id);
  if (existing && existing.status === "ACTIVE") throw new UserError("That company is already a member.");
  if (existing) await db.consolidationMember.update({ where: { id: existing.id }, data: { status: "INVITED", ownershipBp, invitedById: actor.userId, decidedAt: null, decidedById: null } });
  else await db.consolidationMember.create({ data: { groupId: g.id, memberTenantId: t.id, ownershipBp, invitedById: actor.userId } });
  await auditTenant({ ...actor, action: "group.invite", entityType: "ConsolidationGroup", entityId: g.id, details: { member: t.slug, ownershipBp } });
}

/** Called in the parent's workspace. */
export async function removeMember(actor: Actor, memberId: string) {
  const m = await db.consolidationMember.findFirst({ where: { id: memberId, group: { tenantId: actor.tenantId } } });
  if (!m) throw new UserError("Member not found.");
  await db.consolidationMember.update({ where: { id: m.id }, data: { status: "REVOKED", decidedById: actor.userId, decidedAt: new Date() } });
  await auditTenant({ ...actor, action: "group.remove_member", entityType: "ConsolidationGroup", entityId: m.groupId, details: { memberTenantId: m.memberTenantId } });
}

/** Called in the subsidiary's workspace: accept, decline or leave. */
export async function decideMembership(actor: Actor, memberId: string, decision: "ACCEPT" | "DECLINE" | "LEAVE") {
  const m = await db.consolidationMember.findFirst({ where: { id: memberId, memberTenantId: actor.tenantId }, include: { group: { include: { tenant: true } } } });
  if (!m) throw new UserError("Invitation not found.");
  if (decision !== "LEAVE" && m.status !== "INVITED") throw new UserError("This invitation has already been answered.");
  if (decision === "LEAVE" && m.status !== "ACTIVE") throw new UserError("Your company is not an active member.");
  const status = decision === "ACCEPT" ? "ACTIVE" : decision === "DECLINE" ? "DECLINED" : "REVOKED";
  await db.consolidationMember.update({ where: { id: m.id }, data: { status, decidedById: actor.userId, decidedAt: new Date() } });
  await auditTenant({ ...actor, action: `group.membership.${decision.toLowerCase()}`, entityType: "ConsolidationMember", entityId: m.id, details: { group: m.group.name, parent: m.group.tenant.name } });
}

export async function addGroupAdjustment(actor: Actor, groupId: string, input: { date: string; description: string; lines: string }) {
  const g = await ownedGroup(actor.tenantId, groupId);
  if (!input.description.trim()) throw new UserError("Describe the adjustment.");
  const date = parseDate(input.date);
  const codes = new Set((await db.account.findMany({ where: { tenantId: actor.tenantId }, select: { code: true } })).map((a) => a.code));
  const lines = input.lines.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i) => {
    const [code, debit = "0", credit = "0"] = l.split(/[,;\t]/).map((x) => x.trim());
    if (!codes.has(code)) throw new UserError(`Line ${i + 1}: ${code} is not an account code in the parent's chart of accounts.`);
    try { return { accountCode: code, debit: toMinor(debit || "0"), credit: toMinor(credit || "0") }; } catch (e) { throw new UserError(`Line ${i + 1}: ${(e as Error).message}`); }
  });
  const v = validateJournalLines(lines.map((l) => ({ accountId: l.accountCode, debit: l.debit, credit: l.credit })));
  if (!v.ok) throw new UserError(v.errors.join(" "));
  await db.consolidationAdjustment.create({ data: { groupId: g.id, date, description: input.description.trim(), createdById: actor.userId, lines: lines.map((l) => ({ accountCode: l.accountCode, debit: toDecimalString(l.debit), credit: toDecimalString(l.credit) })) } });
  await auditTenant({ ...actor, action: "group.adjustment", entityType: "ConsolidationGroup", entityId: g.id, details: { description: input.description, date: input.date } });
}

export async function deleteGroupAdjustment(actor: Actor, id: string) {
  const a = await db.consolidationAdjustment.findFirst({ where: { id, group: { tenantId: actor.tenantId } } });
  if (!a) throw new UserError("Adjustment not found.");
  await db.consolidationAdjustment.delete({ where: { id } });
  await auditTenant({ ...actor, action: "group.adjustment.delete", entityType: "ConsolidationGroup", entityId: a.groupId, details: { description: a.description } });
}

// ─────────────────────────── consolidation ───────────────────────────

/** Synthetic group accounts (ids are codes in consolidated maps). */
const SYNTH: Record<string, { name: string; type: AccountType; subtype: AccountSubtype }> = {
  "~CTA": { name: "Foreign currency translation reserve", type: "EQUITY", subtype: "OTHER_EQUITY" },
  "~NCI": { name: "Non-controlling interests", type: "EQUITY", subtype: "OTHER_EQUITY" },
  "~ICB": { name: "Unreconciled intercompany balances", type: "ASSET", subtype: "OTHER_CURRENT_ASSET" },
  "~ICP": { name: "Unreconciled intercompany income/expense", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
};

interface MemberResult {
  tenantId: string; name: string; currency: string; ownershipBp: number; closingRate: bigint; averageRate: bigint;
  closing: Map<string, Minor>; movement: Map<string, Minor>; eliminated: Minor; eliminatedPl: Minor; profit: Minor; equity: Minor;
}

async function rates(ownerId: string, currency: string, groupCurrency: string, from: Date, to: Date) {
  if (currency === groupCurrency) return { closing: SCALE_ONE, average: SCALE_ONE, missing: false };
  const [closing, inRange] = await Promise.all([
    db.currencyRate.findFirst({ where: { tenantId: ownerId, currency, date: { lte: to } }, orderBy: { date: "desc" } }),
    db.currencyRate.findMany({ where: { tenantId: ownerId, currency, date: { gte: from, lte: to } } }),
  ]);
  if (!closing) return { closing: SCALE_ONE, average: SCALE_ONE, missing: true };
  const c = rateToScaled(closing.rate.toString());
  const avg = inRange.length ? inRange.reduce((t, r) => t + rateToScaled(r.rate.toString()), 0n) / BigInt(inRange.length) : c;
  return { closing: c, average: avg, missing: false };
}

export async function consolidate(ownerTenantId: string, groupId: string, from: Date, to: Date) {
  const g = await ownedGroup(ownerTenantId, groupId);
  const owner = await db.tenant.findUniqueOrThrow({ where: { id: ownerTenantId } });
  const members = [
    { tenantId: owner.id, name: owner.name, currency: owner.baseCurrency, ownershipBp: 10000 },
    ...g.members.filter((m) => m.status === "ACTIVE").map((m) => ({ tenantId: m.memberTenantId, name: m.memberTenant.name, currency: m.memberTenant.baseCurrency, ownershipBp: m.ownershipBp })),
  ];
  const elim = new Set(g.eliminationCodes);
  const defs = new Map<string, LedgerAccount>();
  for (const a of await loadAccounts(owner.id)) defs.set(a.code, { id: a.code, code: a.code, name: a.name, type: a.type, subtype: a.subtype });
  const warnings: string[] = [];
  const results: MemberResult[] = [];

  for (const m of members) {
    const [accounts, closingRaw, movementRaw] = await Promise.all([
      loadAccounts(m.tenantId),
      netBalances(m.tenantId, { to }),
      netBalances(m.tenantId, { from, to, excludeClosing: true }),
    ]);
    const r = await rates(owner.id, m.currency, g.currency, from, to);
    if (r.missing) warnings.push(`No ${m.currency} rate on or before ${to.toISOString().slice(0, 10)}: ${m.name} is shown untranslated. Add rates under Treasury → FX.`);
    const closing = new Map<string, Minor>(), movement = new Map<string, Minor>();
    let eliminated = 0n, eliminatedPl = 0n, translatedSum = 0n, profit = 0n, equity = 0n;
    for (const a of accounts) {
      if (!defs.has(a.code)) defs.set(a.code, { id: a.code, code: a.code, name: `${a.name} (${m.name})`, type: a.type, subtype: a.subtype });
      const pl = a.type === "INCOME" || a.type === "EXPENSE";
      const rate = pl ? r.average : r.closing;
      const c = translate(closingRaw.get(a.id) ?? 0n, rate);
      const mv = pl ? translate(movementRaw.get(a.id) ?? 0n, r.average) : translate(movementRaw.get(a.id) ?? 0n, r.closing);
      translatedSum += c;
      if (pl) profit -= mv;
      if (a.type === "EQUITY" || pl) equity -= c;
      if (elim.has(a.code)) {
        if (pl) { eliminatedPl += c; } else eliminated += c;
        continue;
      }
      if (c) closing.set(a.code, (closing.get(a.code) ?? 0n) + c);
      if (mv) movement.set(a.code, (movement.get(a.code) ?? 0n) + mv);
    }
    // Translation difference keeps each member's translated trial balance in balance
    if (translatedSum !== 0n) { closing.set("~CTA", (closing.get("~CTA") ?? 0n) - translatedSum); equity += translatedSum; }
    results.push({ ...m, closingRate: r.closing, averageRate: r.average, closing, movement, eliminated, eliminatedPl, profit, equity });
  }

  // Combine
  const group = new Map<string, Minor>(), groupMovement = new Map<string, Minor>();
  const add = (map: Map<string, Minor>, k: string, v: Minor) => { if (v) map.set(k, (map.get(k) ?? 0n) + v); };
  for (const r of results) { for (const [k, v] of r.closing) add(group, k, v); for (const [k, v] of r.movement) add(groupMovement, k, v); }
  const residual = results.reduce((t, r) => t + r.eliminated, 0n), residualPl = results.reduce((t, r) => t + r.eliminatedPl, 0n);
  if (residual) { add(group, "~ICB", residual); warnings.push(`Intercompany balances do not agree: ${toDecimalString(residual)} left after elimination.`); }
  if (residualPl) { add(group, "~ICP", residualPl); add(groupMovement, "~ICP", residualPl); warnings.push(`Intercompany income and expenses do not agree: ${toDecimalString(residualPl)} left after elimination.`); }

  // Non-controlling interests
  const reAccount = [...defs.values()].find((a) => a.subtype === "RETAINED_EARNINGS")?.code;
  let nciProfit = 0n, nciEquity = 0n;
  for (const r of results.filter((x) => x.ownershipBp < 10000)) {
    const share = 10000 - r.ownershipBp;
    nciEquity += applyBp(r.equity, share);
    nciProfit += applyBp(r.profit, share);
  }
  if (nciEquity && reAccount) { add(group, reAccount, nciEquity); add(group, "~NCI", -nciEquity); }

  // Top-side adjustments
  for (const adj of g.adjustments) {
    if (adj.date > to) continue;
    for (const l of adj.lines as { accountCode: string; debit: string; credit: string }[]) {
      const net = toMinor(l.debit) - toMinor(l.credit);
      add(group, l.accountCode, net);
      const def = defs.get(l.accountCode);
      if (adj.date >= from && def && (def.type === "INCOME" || def.type === "EXPENSE")) add(groupMovement, l.accountCode, net);
    }
  }

  for (const [code, s] of Object.entries(SYNTH)) if (group.has(code) || groupMovement.has(code)) defs.set(code, { id: code, code, ...s });
  const accounts = [...defs.values()].sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  return { group: g, owner, members: results, accounts, closing: group as NetBalances, movement: groupMovement as NetBalances, nciProfit, nciEquity, warnings, eliminated: { balances: residual, pl: residualPl } };
}

/** Prior-year figures need a second consolidation; kept separate because it is slower. */
export async function consolidatedSeries(ownerTenantId: string, groupId: string, from: Date, to: Date) {
  return consolidate(ownerTenantId, groupId, from, to);
}

export const priorRange = (from: Date, to: Date) => {
  const f = new Date(from); f.setUTCFullYear(f.getUTCFullYear() - 1);
  const t = new Date(to); t.setUTCFullYear(t.getUTCFullYear() - 1);
  return { from: f, to: t, dayBeforeFrom: dayBefore(f) };
};
