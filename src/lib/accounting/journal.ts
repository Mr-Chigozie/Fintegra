import { sum, type Minor } from "./money";
import type { EntryLine, LedgerAccount, NetBalances } from "./types";

export interface JournalValidation {
  ok: boolean;
  errors: string[];
  totalDebit: Minor;
  totalCredit: Minor;
}

/**
 * The fundamental rule: every posted transaction has at least one debit and one
 * credit line, each line is one-sided and non-negative, and debits equal credits.
 */
export function validateJournalLines(lines: EntryLine[]): JournalValidation {
  const errors: string[] = [];
  if (lines.length < 2) errors.push("A journal entry needs at least two lines.");

  lines.forEach((l, i) => {
    const n = i + 1;
    if (!l.accountId) errors.push(`Line ${n}: select an account.`);
    if (l.debit < 0n || l.credit < 0n) errors.push(`Line ${n}: amounts cannot be negative.`);
    if (l.debit > 0n && l.credit > 0n) errors.push(`Line ${n}: a line cannot carry both a debit and a credit.`);
    if (l.debit === 0n && l.credit === 0n) errors.push(`Line ${n}: enter a debit or a credit amount.`);
  });

  const totalDebit = sum(lines.map((l) => l.debit));
  const totalCredit = sum(lines.map((l) => l.credit));
  if (totalDebit !== totalCredit) errors.push("Total debits must equal total credits.");
  if (totalDebit === 0n) errors.push("The entry has no value.");
  if (!lines.some((l) => l.debit > 0n) || !lines.some((l) => l.credit > 0n)) {
    errors.push("An entry needs at least one debit line and one credit line.");
  }

  return { ok: errors.length === 0, errors: [...new Set(errors)], totalDebit, totalCredit };
}

/** Correcting a posted entry: an equal and opposite entry (debits ↔ credits). */
export function buildReversalLines(lines: EntryLine[]): EntryLine[] {
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
}

/** Aggregate lines into per-account net balances (debits − credits). */
export function netByAccount(lines: Iterable<Pick<EntryLine, "accountId" | "debit" | "credit">>): NetBalances {
  const out: NetBalances = new Map();
  for (const l of lines) out.set(l.accountId, (out.get(l.accountId) ?? 0n) + l.debit - l.credit);
  return out;
}

/**
 * Year-end closing entry: transfers the balance of every income and expense
 * account to retained earnings so the new year starts with nil P&L balances.
 * `balances` must be the cumulative balances as at the year-end date.
 */
export function buildClosingLines(
  accounts: LedgerAccount[],
  balances: NetBalances,
  retainedEarningsAccountId: string,
): EntryLine[] {
  const lines: EntryLine[] = [];
  let net = 0n; // net debit of all P&L accounts (negative = profit)
  for (const a of accounts) {
    if (a.type !== "INCOME" && a.type !== "EXPENSE") continue;
    const bal = balances.get(a.id) ?? 0n;
    if (bal === 0n) continue;
    net += bal;
    lines.push({
      accountId: a.id,
      debit: bal < 0n ? -bal : 0n,
      credit: bal > 0n ? bal : 0n,
      description: `Close ${a.code} ${a.name} to retained earnings`,
    });
  }
  if (lines.length === 0) return [];
  if (net !== 0n) {
    lines.push({
      accountId: retainedEarningsAccountId,
      debit: net > 0n ? net : 0n, // loss reduces retained earnings
      credit: net < 0n ? -net : 0n, // profit increases retained earnings
      description: net < 0n ? "Profit for the year" : "Loss for the year",
    });
  }
  return lines;
}
