/**
 * Pure business rules for the enterprise modules (no database access).
 * All money is integer minor units (bigint); rates are basis points (750 = 7.5%).
 */
import { sum, toMinor, type Minor } from "../accounting/money";
import type { EntryLine } from "../accounting/types";

/** x × bp / 10 000, rounded half away from zero. */
export function applyBp(x: Minor, bp: number): Minor {
  const n = x * BigInt(Math.round(bp));
  const half = 5000n;
  return n >= 0n ? (n + half) / 10000n : -((-n + half) / 10000n);
}

/** Parse a rate such as "7.5" (percent) into basis points. */
export function percentToBp(s: string): number {
  const v = Number(String(s).trim() || "0");
  if (!Number.isFinite(v) || v < 0 || v > 100) throw new Error(`Invalid rate "${s}".`);
  return Math.round(v * 100);
}

// ─────────────────────────── Documents (invoices / bills) ───────────────────────────

export interface DocLineInput { accountId: string; departmentId?: string | null; description: string; quantity: string; unitPrice: string; taxRateBp: number }
export interface DocLine extends DocLineInput { qty4: bigint; unitPriceMinor: Minor; amount: Minor; taxAmount: Minor }

/** Quantity to 4 decimal places as a scaled integer. */
export function parseQuantity(q: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(String(q).replace(/,/g, "").trim() || "1");
  if (!m) throw new Error(`Invalid quantity "${q}".`);
  return BigInt(m[1]) * 10000n + BigInt((m[2] ?? "").padEnd(4, "0"));
}

export function priceLines(lines: DocLineInput[]): { lines: DocLine[]; subtotal: Minor; taxAmount: Minor; total: Minor } {
  const out = lines.map((l) => {
    const qty4 = parseQuantity(l.quantity);
    const unitPriceMinor = toMinor(l.unitPrice);
    if (qty4 <= 0n) throw new Error("Quantity must be greater than zero.");
    if (unitPriceMinor < 0n) throw new Error("Unit price cannot be negative.");
    const amount = (qty4 * unitPriceMinor + 5000n) / 10000n;
    return { ...l, qty4, unitPriceMinor, amount, taxAmount: applyBp(amount, l.taxRateBp) };
  });
  const subtotal = sum(out.map((l) => l.amount));
  const taxAmount = sum(out.map((l) => l.taxAmount));
  return { lines: out, subtotal, taxAmount, total: subtotal + taxAmount };
}

export interface DocAccounts { control: string; tax: string }

/**
 * Invoice: Dr receivables (total) / Cr income per line / Cr VAT output.
 * Bill:    Dr expense per line / Dr VAT input / Cr payables (total).
 */
export function documentJournalLines(kind: "INVOICE" | "BILL", priced: ReturnType<typeof priceLines>, acc: DocAccounts, partyLabel: string): (EntryLine & { departmentId?: string | null })[] {
  const invoice = kind === "INVOICE";
  const side = (amount: Minor, debit: boolean) => (debit ? { debit: amount, credit: 0n } : { debit: 0n, credit: amount });
  const out: (EntryLine & { departmentId?: string | null })[] = [
    { accountId: acc.control, ...side(priced.total, invoice), description: partyLabel },
    ...priced.lines.filter((l) => l.amount > 0n).map((l) => ({ accountId: l.accountId, departmentId: l.departmentId, ...side(l.amount, !invoice), description: l.description })),
  ];
  if (priced.taxAmount > 0n) out.push({ accountId: acc.tax, ...side(priced.taxAmount, !invoice), description: invoice ? "VAT output" : "VAT input" });
  return out;
}

/**
 * Receipt: Dr bank (amount − WHT) / Dr WHT receivable / Cr receivables (amount).
 * Payment: Dr payables (amount) / Cr bank (amount − WHT) / Cr WHT payable.
 */
export function settlementJournalLines(kind: "RECEIPT" | "PAYMENT", amount: Minor, wht: Minor, acc: { bank: string; control: string; wht: string }, label: string): EntryLine[] {
  if (amount <= 0n) throw new Error("The amount must be greater than zero.");
  if (wht < 0n || wht >= amount) throw new Error("Withholding tax must be less than the amount.");
  const cash = amount - wht;
  if (kind === "RECEIPT") {
    const l: EntryLine[] = [{ accountId: acc.bank, debit: cash, credit: 0n, description: label }];
    if (wht > 0n) l.push({ accountId: acc.wht, debit: wht, credit: 0n, description: "WHT deducted by customer" });
    l.push({ accountId: acc.control, debit: 0n, credit: amount, description: label });
    return l;
  }
  const l: EntryLine[] = [
    { accountId: acc.control, debit: amount, credit: 0n, description: label },
    { accountId: acc.bank, debit: 0n, credit: cash, description: label },
  ];
  if (wht > 0n) l.push({ accountId: acc.wht, debit: 0n, credit: wht, description: "WHT deducted at source" });
  return l;
}

/** Allocate a settlement across open documents; each allocation ≤ the document's outstanding balance. */
export function validateAllocations(allocs: { documentId: string; amount: Minor; outstanding: Minor }[]): Minor {
  let total = 0n;
  for (const a of allocs) {
    if (a.amount < 0n) throw new Error("Allocations cannot be negative.");
    if (a.amount > a.outstanding) throw new Error("An allocation exceeds the document's outstanding balance.");
    total += a.amount;
  }
  if (total <= 0n) throw new Error("Allocate the amount to at least one open document.");
  return total;
}

// ─────────────────────────── Approval matrix ───────────────────────────

export interface ApprovalRuleLite { id: string; level: number; minAmount: Minor; roleId: string; departmentId?: string | null; approverUserId?: string | null }
export interface ApprovalLite { level: number; userId: string; decision: string }

/**
 * Levels that apply to an amount. Within a level the rule with the highest
 * threshold not above the amount wins, so larger amounts escalate to more senior roles.
 */
export function requiredLevels(rules: ApprovalRuleLite[], amount: Minor): ApprovalRuleLite[] {
  const byLevel = new Map<number, ApprovalRuleLite>();
  for (const r of rules) {
    if (r.minAmount > amount) continue;
    const cur = byLevel.get(r.level);
    if (!cur || r.minAmount > cur.minAmount) byLevel.set(r.level, r);
  }
  return [...byLevel.values()].sort((a, b) => a.level - b.level);
}

/**
 * Which chain applies to an item: the rules of the nearest department in its
 * path (the item's department, then its parent, and so on) that has rules of
 * its own; otherwise the company-wide rules (no department).
 */
export function chainFor<R extends { departmentId?: string | null }>(rules: R[], departmentPath: string[]): { rules: R[]; departmentId: string | null } {
  for (const d of departmentPath) {
    const own = rules.filter((r) => r.departmentId === d);
    if (own.length) return { rules: own, departmentId: d };
  }
  return { rules: rules.filter((r) => !r.departmentId), departmentId: null };
}

/** The next level awaiting approval, or null when every level has approved. */
export function nextApprovalLevel(required: ApprovalRuleLite[], approvals: ApprovalLite[]): ApprovalRuleLite | null {
  const done = new Set(approvals.filter((a) => a.decision === "APPROVED").map((a) => a.level));
  return required.find((r) => !done.has(r.level)) ?? null;
}

/** Returns a reason the user may not approve, or null if they may. */
export function approvalBlocker(rule: ApprovalRuleLite, user: { id: string; roleId: string }, preparers: (string | null | undefined)[], approvals: ApprovalLite[]): string | null {
  if (user.roleId !== rule.roleId) return "This approval level belongs to a different role.";
  if (rule.approverUserId && rule.approverUserId !== user.id) return "This approval level is assigned to a named approver.";
  if (preparers.includes(user.id)) return "Segregation of duties: you cannot approve a document you prepared or submitted.";
  if (approvals.some((a) => a.decision === "APPROVED" && a.userId === user.id)) return "You have already approved this document at an earlier level.";
  return null;
}

// ─────────────────────────── Budget control ───────────────────────────

export type BudgetControlMode = "NONE" | "WARN" | "BLOCK";
export interface BudgetCheckLine { key: string; label: string; amount: Minor; budget: Minor | null; actual: Minor; committed: Minor }

/** Compare requested spend with what is left of the budget (budget − actual − commitments). */
export function checkBudget(mode: BudgetControlMode, lines: BudgetCheckLine[]): { blocked: boolean; messages: string[] } {
  if (mode === "NONE") return { blocked: false, messages: [] };
  const messages: string[] = [];
  const byKey = new Map<string, BudgetCheckLine & { requested: Minor }>();
  for (const l of lines) {
    const cur = byKey.get(l.key);
    byKey.set(l.key, cur ? { ...cur, requested: cur.requested + l.amount } : { ...l, requested: l.amount });
  }
  for (const l of byKey.values()) {
    if (l.budget === null) { messages.push(`${l.label}: no budget allocated.`); continue; }
    const available = l.budget - l.actual - l.committed;
    if (l.requested > available) messages.push(`${l.label}: requested ${fmt(l.requested)} exceeds available budget ${fmt(available)}.`);
  }
  return { blocked: mode === "BLOCK" && messages.length > 0, messages };
}
const fmt = (m: Minor) => {
  const neg = m < 0n; const a = neg ? -m : m;
  return `${neg ? "-" : ""}${(a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(a % 100n).toString().padStart(2, "0")}`;
};

/** Budget to date: the annual amount phased evenly over the elapsed months. */
export function phasedBudget(annual: Minor, monthsElapsed: number, totalMonths = 12): Minor {
  const m = Math.max(0, Math.min(totalMonths, monthsElapsed));
  return (annual * BigInt(m)) / BigInt(totalMonths);
}

// ─────────────────────────── Ageing ───────────────────────────

export const AGEING_BUCKETS = ["Current", "1–30 days", "31–60 days", "61–90 days", "Over 90 days"] as const;

export function ageingBucket(dueDate: Date, asAt: Date): number {
  const days = Math.floor((asAt.getTime() - dueDate.getTime()) / 86_400_000);
  if (days <= 0) return 0;
  if (days <= 30) return 1;
  if (days <= 60) return 2;
  if (days <= 90) return 3;
  return 4;
}

export function ageing<T extends { dueDate: Date; outstanding: Minor }>(items: T[], asAt: Date): Minor[] {
  const out: Minor[] = [0n, 0n, 0n, 0n, 0n];
  for (const i of items) out[ageingBucket(i.dueDate, asAt)] += i.outstanding;
  return out;
}

// ─────────────────────────── Bank reconciliation ───────────────────────────

export interface ReconItem { id: string; date: Date; amount: Minor }

/**
 * Pair statement lines with ledger lines of the same signed amount, closest
 * date first, within a tolerance. Each item is used at most once.
 */
export function autoMatch(statement: ReconItem[], ledger: ReconItem[], toleranceDays = 7): [string, string][] {
  const used = new Set<string>();
  const pairs: [string, string][] = [];
  const sorted = [...statement].sort((a, b) => a.date.getTime() - b.date.getTime());
  for (const s of sorted) {
    let best: ReconItem | null = null;
    let bestGap = Infinity;
    for (const l of ledger) {
      if (used.has(l.id) || l.amount !== s.amount) continue;
      const gap = Math.abs(l.date.getTime() - s.date.getTime()) / 86_400_000;
      if (gap <= toleranceDays && gap < bestGap) { best = l; bestGap = gap; }
    }
    if (best) { used.add(best.id); pairs.push([s.id, best.id]); }
  }
  return pairs;
}

// ─────────────────────────── Cash forecast ───────────────────────────

export interface ForecastFlow { date: Date; amount: Minor }
export interface ForecastWeek { start: Date; inflow: Minor; outflow: Minor; closing: Minor }

/** Weekly cash forecast; anything overdue falls into the first week. */
export function weeklyForecast(opening: Minor, flows: ForecastFlow[], start: Date, weeks = 13): ForecastWeek[] {
  const out: ForecastWeek[] = [];
  let bal = opening;
  for (let w = 0; w < weeks; w++) {
    const ws = new Date(start.getTime() + w * 7 * 86_400_000);
    const we = new Date(ws.getTime() + 7 * 86_400_000);
    let inflow = 0n, outflow = 0n;
    for (const f of flows) {
      const t = f.date.getTime();
      const inWeek = (w === 0 ? t < we.getTime() : t >= ws.getTime() && t < we.getTime());
      if (!inWeek) continue;
      if (f.amount >= 0n) inflow += f.amount; else outflow += -f.amount;
    }
    bal += inflow - outflow;
    out.push({ start: ws, inflow, outflow, closing: bal });
  }
  return out;
}

// ─────────────────────────── CSV ───────────────────────────

/** RFC 4180-style CSV parser (quoted fields, escaped quotes, CRLF). Blank rows are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row.map((x) => x.trim()));
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row.map((x) => x.trim()));
  return rows;
}

/** CSV with a header row → objects keyed by lower-cased header. */
export function csvRecords(text: string): Record<string, string>[] {
  const [head, ...rest] = parseCsv(text);
  if (!head) return [];
  const keys = head.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
  return rest.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}
