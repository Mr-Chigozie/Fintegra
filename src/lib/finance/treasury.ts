/** Treasury calculations (pure). */
import type { Minor } from "../accounting/money";

const DAY = 86_400_000;
export const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / DAY);

/** Simple interest: principal × rate × days / basis, rounded half up to the kobo. */
export function simpleInterest(principal: Minor, rateBp: number, days: number, basis = 365): Minor {
  if (principal <= 0n || days <= 0 || rateBp <= 0) return 0n;
  const num = principal * BigInt(rateBp) * BigInt(days);
  const den = 10000n * BigInt(basis);
  return (num * 2n + den) / (2n * den);
}

/** Rates are stored with 8 decimals. */
export function rateToScaled(rate: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(rate.trim());
  if (!m) throw new Error(`Invalid exchange rate "${rate}".`);
  const r = BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0"));
  if (r <= 0n) throw new Error("The exchange rate must be greater than zero.");
  return r;
}

/** Translate a foreign amount (minor units) at a scaled rate into base minor units, half away from zero. */
export function translate(foreign: Minor, rateScaled: bigint): Minor {
  const num = foreign * rateScaled;
  const den = 100_000_000n;
  const q = num / den, r = num % den;
  if ((r < 0n ? -r : r) * 2n >= den) return q + (num < 0n ? -1n : 1n);
  return q;
}

export interface RevalInput { accountId: string; foreignNet: Minor; rateScaled: bigint; ledgerNet: Minor }
/** Retranslate monetary balances (IAS 21): difference = translated − carrying amount, all as net debit. */
export function revaluation(items: RevalInput[]) {
  const lines = items.map((i) => {
    const revalued = translate(i.foreignNet, i.rateScaled);
    return { ...i, revalued, difference: revalued - i.ledgerNet };
  });
  const gains = lines.filter((l) => l.difference > 0n).reduce((t, l) => t + l.difference, 0n);
  const losses = lines.filter((l) => l.difference < 0n).reduce((t, l) => t - l.difference, 0n);
  return { lines, gains, losses, net: gains - losses };
}

export const MATURITY_BUCKETS = ["Matured / due", "Within 30 days", "31–90 days", "91–180 days", "181–365 days", "Over 1 year"] as const;
export function maturityBucket(maturity: Date, asAt: Date): number {
  const d = daysBetween(asAt, maturity);
  if (d <= 0) return 0;
  if (d <= 30) return 1;
  if (d <= 90) return 2;
  if (d <= 180) return 3;
  if (d <= 365) return 4;
  return 5;
}
